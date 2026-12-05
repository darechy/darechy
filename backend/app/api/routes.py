"""REST API. Контракт синхронизирован с frontend/src/api.ts."""

import asyncio
import json
import logging
import tempfile
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from subprocess import CalledProcessError, TimeoutExpired
from threading import Event
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Form, HTTPException, Request, Response, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from app.api.plan_routes import _bearer, current_user, get_store
from app.chat.attachments import MAX_FILE_BYTES, extract_attachment
from app.llm.streaming import GenerationStopped, StreamRun, current_stream
from app.models.schemas import ChatRequest, ChatResponse, Situation
from app.services.catalog import Catalog
from app.voice.gateway import AUDIO_INPUT_FORMATS, VoiceGateway


def get_catalog(request: Request) -> Catalog:
    return request.app.state.catalog


def get_voice(request: Request) -> VoiceGateway:
    return request.app.state.voice


api_router = APIRouter(prefix="/api")


@api_router.get("/services")
def list_services(catalog: Catalog = Depends(get_catalog)) -> list[dict]:
    """Каталог услуг. Черновики не отдаём: карточка ждёт проверки человеком."""
    return [
        s.model_dump() for s in catalog.all() if s.status != "черновик"
    ]


@api_router.get("/services/{service_id}")
def get_service(service_id: str, catalog: Catalog = Depends(get_catalog)) -> dict:
    service = catalog.get(service_id)
    if service is None or service.status == "черновик":
        raise HTTPException(status_code=404, detail="Услуга не найдена")
    return service.model_dump()


@api_router.get("/situations")
def list_situations(catalog: Catalog = Depends(get_catalog)) -> list[Situation]:
    return catalog.situations()


@api_router.get("/situations/{situation_id}")
def get_situation(situation_id: str, catalog: Catalog = Depends(get_catalog)) -> dict:
    situation = next(
        (s for s in catalog.situations() if s.id == situation_id), None
    )
    if situation is None:
        raise HTTPException(status_code=404, detail="Ситуация не найдена")
    services = [catalog.get(sid) for sid in situation.service_ids]
    return {
        **situation.model_dump(),
        "services": [s.model_dump() for s in services if s is not None and s.status != "черновик"],
    }


def quota_day() -> str:
    return datetime.now(ZoneInfo("Europe/Minsk")).date().isoformat()


@api_router.get("/chat/quota")
def chat_quota(request: Request) -> dict:
    limit = request.app.state.settings.chat_deep_daily_limit
    if not _bearer(request):
        return {"limit": limit, "remaining": None}
    store = get_store(request)
    user = current_user(request, store)
    used = store.deep_used(user["id"], quota_day())
    return {"limit": limit, "remaining": max(0, limit - used)}


def reserve_effort(request: Request, effort: str) -> None:
    if effort != "deep":
        return
    if not _bearer(request):
        raise HTTPException(status_code=401, detail="Войдите в аккаунт, чтобы использовать «Максимум».")
    store = get_store(request)
    user = current_user(request, store)
    limit = request.app.state.settings.chat_deep_daily_limit
    if not store.take_deep_slot(user["id"], quota_day(), limit):
        raise HTTPException(status_code=429, detail=f"Дневной лимит «Максимума» ({limit}) исчерпан. Сброс в полночь по Минску.")


def stream_answer(generate: Callable[[], ChatResponse]) -> StreamingResponse:
    async def lines():
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[dict | None] = asyncio.Queue()
        cancelled = Event()

        def enqueue(event: dict | None) -> None:
            if not cancelled.is_set():
                loop.call_soon_threadsafe(queue.put_nowait, event)

        def work() -> None:
            marker = current_stream.set(StreamRun(cancelled, lambda text: enqueue({"type": "delta", "text": text})))
            try:
                response = generate()
                enqueue({"type": "done", "response": response.model_dump()})
            except GenerationStopped:
                pass
            except Exception:
                logging.getLogger(__name__).exception("Streaming chat failed")
                enqueue({"type": "error", "message": "Не удалось закончить ответ. Попробуйте ещё раз."})
            finally:
                current_stream.reset(marker)
                enqueue(None)

        worker = asyncio.create_task(asyncio.to_thread(work))
        try:
            while (event := await queue.get()) is not None:
                yield json.dumps(event, ensure_ascii=False) + "\n"
        finally:
            cancelled.set()
            worker.cancel()

    return StreamingResponse(lines(), media_type="application/x-ndjson",
                             headers={"Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no"})


@api_router.post("/chat", response_model=ChatResponse)
def chat(body: ChatRequest, request: Request) -> ChatResponse:
    reserve_effort(request, body.effort)
    return answer(body, request, namespace="portal")


@api_router.post("/chat/stream")
def chat_stream(body: ChatRequest, request: Request) -> StreamingResponse:
    reserve_effort(request, body.effort)
    return stream_answer(lambda: answer(body, request, namespace="portal"))


def answer(body: ChatRequest, request: Request, namespace: str) -> ChatResponse:
    orchestrator = request.app.state.orchestrator
    if body.session_id:
        body = body.model_copy(update={"session_id": f"{namespace}:{body.session_id}"})
    return orchestrator.answer(body)


def read_chat_attachment(file: UploadFile):
    if file.size is not None and file.size > MAX_FILE_BYTES:
        raise HTTPException(status_code=413, detail="Размер файла должен быть не больше 2 МБ.")
    data = file.file.read(MAX_FILE_BYTES + 1)
    if len(data) > MAX_FILE_BYTES:
        raise HTTPException(status_code=413, detail="Размер файла должен быть не больше 2 МБ.")
    name = Path((file.filename or "").replace(chr(92), "/")).name[:160]
    try:
        text, partial = extract_attachment(name, data)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return name, text, partial


@api_router.post("/chat/attachment", response_model=ChatResponse)
@api_router.post("/chat/attachment/stream", response_model=None)
def chat_attachment(
    request: Request,
    file: UploadFile,
    message: str = Form(min_length=1, max_length=4096),
    session_id: str | None = Form(default=None, max_length=160),
    effort: Literal["quick", "standard", "deep"] = Form(default="standard"),
) -> ChatResponse | StreamingResponse:
    name, text, partial = read_chat_attachment(file)
    reserve_effort(request, effort)
    body = ChatRequest(message=message, session_id=f"portal:{session_id}" if session_id else None, effort=effort)

    def generate() -> ChatResponse:
        return request.app.state.orchestrator.answer_attachment(body, name, text, partial)

    return stream_answer(generate) if request.url.path.endswith("/stream") else generate()


@api_router.post("/voice/transcribe")
async def transcribe(
    file: UploadFile,
    voice: VoiceGateway = Depends(get_voice),
) -> dict:
    """Голосовой вход портала/киоска (webm/opus → текст)."""
    if not voice.available():
        raise HTTPException(
            status_code=503,
            detail="Голосовой шлюз недоступен: не установлен ffmpeg",
        )
    suffix = Path(file.filename or "audio.webm").suffix.lower()
    if suffix not in AUDIO_INPUT_FORMATS:
        raise HTTPException(status_code=415, detail="Формат аудио не поддерживается")
    limit = 10 * 1024 * 1024
    if file.size is not None and file.size > limit:
        raise HTTPException(status_code=413, detail="Аудиофайл больше 10 МиБ")
    audio = await file.read(limit + 1)
    if len(audio) > limit:
        raise HTTPException(status_code=413, detail="Аудиофайл больше 10 МиБ")
    if not audio:
        raise HTTPException(status_code=422, detail="Пустой аудиофайл")
    try:
        with tempfile.TemporaryDirectory() as directory:
            tmp = Path(directory) / f"audio{suffix}"
            await run_in_threadpool(tmp.write_bytes, audio)
            text = await run_in_threadpool(voice.transcribe_file, tmp)
    except (CalledProcessError, TimeoutExpired) as exc:
        raise HTTPException(status_code=422, detail="Не удалось прочитать аудио") from exc
    except (RuntimeError, ImportError) as exc:
        raise HTTPException(status_code=503, detail="Распознавание речи недоступно") from exc
    return {"text": text}


class SynthesisRequest(BaseModel):
    text: str = Field(min_length=1)
    lang: str | None = None


@api_router.post("/voice/synthesize")
def synthesize(
    body: SynthesisRequest,
    voice: VoiceGateway = Depends(get_voice),
) -> Response:
    """Текст → OGG/Opus (озвучка ответа на портале/киоске).

    Тело: {"text": "...", "lang": "ru"}. Если TTS-окружение не готово — 503:
    фронт в этом случае просто показывает текст.
    """
    text = body.text.strip()
    if not text:
        raise HTTPException(status_code=422, detail="Пустой text")
    if len(text) > 2000:
        text = text[:2000]  # ответ длиннее ~1,5 минут речи не озвучиваем
    lang = body.lang or "ru"
    if not voice.tts_available():
        raise HTTPException(
            status_code=503,
            detail="TTS недоступен: не установлен torch или ffmpeg",
        )
    try:
        audio = voice.synthesize_to_ogg(text, lang=lang)
    except (RuntimeError, ValueError) as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return Response(content=audio, media_type="audio/ogg")
