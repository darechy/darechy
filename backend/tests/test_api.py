"""Интеграционные тесты API: сессия каталога + оркестратор на фейках.

Подменяем app.state.orchestrator до старта приложения — так тестируем
HTTP-контракт без сети, Docker и Ollama.
"""

import pytest
from fastapi.testclient import TestClient

from app.chat.orchestrator import REFUSAL_TEMPLATE, Orchestrator
from app.core.config import Settings
from app.main import app
from tests.fakes import FakeLlm
from tests.test_retrieval import _store_with_chunks


@pytest.fixture()
def client() -> TestClient:
    with TestClient(app) as c:
        settings = Settings(app_env="test")
        orch = Orchestrator(settings, _store_with_chunks(), FakeLlm())
        c.app.state.orchestrator = orch
        yield c


def test_health(client: TestClient) -> None:
    resp = client.get("/health")
    assert resp.status_code == 200
    assert resp.json()["status"] == "ok"


def test_services_list(client: TestClient) -> None:
    services = client.get("/api/services").json()
    assert len(services) >= 3
    assert {"id", "title", "checklist", "sources"} <= set(services[0].keys())


def test_service_by_id_and_404(client: TestClient) -> None:
    service = client.get("/api/services/posobie-rozhdenie").json()
    assert "рождени" in service["title"].lower()
    assert client.get("/api/services/net-takoy").status_code == 404


def test_situations(client: TestClient) -> None:
    situations = client.get("/api/situations").json()
    assert situations, "Ситуации обязаны собираться из каталога услуг"
    first = situations[0]
    assert {"id", "title", "service_ids"} <= set(first.keys())

    detail = client.get(f"/api/situations/{first['id']}").json()
    assert detail["services"], "Деталь ситуации содержит услуги"
    assert client.get("/api/situations/net-takoy").status_code == 404


def test_chat_endpoint_contract(client: TestClient) -> None:
    """API /api/chat отдаёт {answer, citations[], refusal, latency_ms}."""
    resp = client.post(
        "/api/chat", json={"message": "какой размер пособия на ребёнка?"}
    )
    assert resp.status_code == 200
    body = resp.json()
    assert {"answer", "citations", "refusal", "latency_ms"} <= set(body.keys())


def test_chat_refusal_contract(client: TestClient) -> None:
    resp = client.post("/api/chat", json={"message": "Какой закон регулирует добычу полезных ископаемых на Марсе?"})
    body = resp.json()
    assert body["refusal"] is True
    assert body["answer"] == REFUSAL_TEMPLATE


def test_chat_validation(client: TestClient) -> None:
    assert client.post("/api/chat", json={"message": ""}).status_code == 422


def test_attachment_uses_model_and_keeps_raw_file_out_of_history(client: TestClient) -> None:
    llm = FakeLlm(chat_script=["Указан срок в семь дней."])
    client.app.state.orchestrator.llm = llm
    response = client.post(
        "/api/chat/attachment",
        data={"message": "Какой срок указан?", "session_id": "file-test", "effort": "quick"},
        files={"file": ("notice.txt", "Проверка вложения. Срок: семь дней.".encode(), "text/plain")},
    )
    assert response.status_code == 200
    assert response.json()["source"] == "attachment"
    assert response.json()["answer"] == "Указан срок в семь дней."
    assert "<attachment>" in llm.chat_calls[0][1]
    assert "Срок: семь дней." in llm.chat_calls[0][1]
    assert all("Проверка вложения" not in turn["content"]
               for turn in client.app.state.orchestrator.sessions.history("portal:file-test"))


@pytest.mark.parametrize(("name", "content", "status"), [
    ("photo.png", b"invalid", 422),
    ("broken.pdf", b"not a PDF", 422),
    ("large.txt", b"a" * (2 * 1024 * 1024 + 1), 413),
])
def test_attachment_rejects_unsupported_or_unreadable_files(client, name, content, status):
    response = client.post(
        "/api/chat/attachment",
        data={"message": "Прочитай этот файл"},
        files={"file": (name, content)},
    )
    assert response.status_code == status


def test_chat_stream_sends_deltas_and_final_response(client: TestClient) -> None:
    import json

    class StreamingFake(FakeLlm):
        def stream_chat(self, *args, on_text=None, **kwargs):
            on_text("Привет,")
            on_text(" я Веда.")
            return "Привет, я Веда."

    client.app.state.orchestrator.llm = StreamingFake()
    response = client.post("/api/chat/stream", json={"message": "Как у тебя дела?"})
    assert response.status_code == 200
    events = [json.loads(line) for line in response.text.splitlines()]
    assert [entry["type"] for entry in events] == ["delta", "delta", "done"]
    assert events[0]["text"] == "Привет,"
    assert events[-1]["response"]["answer"] == "Привет, я Веда."


def test_deep_limit_is_per_account_and_applies_to_stream_and_legacy(client: TestClient, tmp_path) -> None:
    from app.plans.store import PlanStore

    state = client.app.state
    state.plans = PlanStore("unused", sqlite_path=tmp_path / "accounts.sqlite3", backend="sqlite")
    assert state.plans.ensure_ready()
    state.settings.chat_deep_daily_limit = 1
    first = state.plans.create_user("first@example.test", "hash")
    second = state.plans.create_user("second@example.test", "hash")
    headers = {"Authorization": "Bearer " + state.plans.create_session(first["id"])}
    other = {"Authorization": "Bearer " + state.plans.create_session(second["id"])}
    body = {"message": "Какой закон регулирует добычу ископаемых на Марсе?", "effort": "deep"}
    try:
        assert client.get("/api/chat/quota").json() == {"limit": 1, "remaining": None}
        assert client.post("/api/chat/stream", json=body).status_code == 401
        assert client.get("/api/chat/quota", headers=headers).json() == {"limit": 1, "remaining": 1}
        assert client.post("/api/chat/stream", headers=headers, json=body).status_code == 200
        assert client.get("/api/chat/quota", headers=headers).json() == {"limit": 1, "remaining": 0}
        assert client.get("/api/chat/quota", headers=other).json() == {"limit": 1, "remaining": 1}
        assert client.post("/api/chat", headers=headers, json=body).status_code == 429
        assert client.post("/api/chat/attachment/stream", headers=headers, data={
            "message": "Прочитай файл", "effort": "deep",
        }, files={"file": ("note.txt", b"test")}).status_code == 429
        assert client.post("/api/chat", headers=other, json=body).status_code == 200
        assert client.post("/api/chat", json={**body, "effort": "quick"}).status_code == 200
    finally:
        state.settings.chat_deep_daily_limit = 10
