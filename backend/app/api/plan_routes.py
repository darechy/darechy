"""Необязательные аккаунты и планы (Postgres). Контракт синхронизирован с frontend/src/api.ts.

Без аккаунта портал хранит план в браузере. Аккаунт нужен только затем, чтобы план
сохранялся в базе и открывался с любого устройства. Храним e-mail и хеш пароля.
"""

from fastapi import APIRouter, Depends, HTTPException, Path, Request, Response
from pydantic import BaseModel, Field

from app.plans.security import hash_password, normalize_email, verify_password

plans_router = APIRouter(prefix="/api")

# Проверка пароля для неизвестного e-mail занимает столько же времени, сколько для известного.
_DUMMY_HASH = hash_password("dummy-password")


class Credentials(BaseModel):
    email: str = Field(max_length=254)
    password: str = Field(min_length=8, max_length=128)


class PlanCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    service_ids: list[str] = Field(min_length=1, max_length=30)


class DoneItems(BaseModel):
    items: list[int] = Field(max_length=200)


def get_store(request: Request):
    store = getattr(request.app.state, "plans", None)
    if store is None or not store.ensure_ready():
        raise HTTPException(status_code=503, detail="База данных недоступна")
    return store


def _bearer(request: Request) -> str | None:
    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    return token.strip() if scheme.lower() == "bearer" and token.strip() else None


def current_user(request: Request, store=Depends(get_store)) -> dict:
    token = _bearer(request)
    user = store.user_for_token(token) if token else None
    if user is None:
        raise HTTPException(status_code=401, detail="Нужно войти")
    return user


# --- аккаунт ---------------------------------------------------------------


@plans_router.post("/auth/register")
def register(body: Credentials, store=Depends(get_store)) -> dict:
    email = normalize_email(body.email)
    if email is None:
        raise HTTPException(status_code=422, detail="Некорректный e-mail")
    user = store.create_user(email, hash_password(body.password))
    if user is None:
        raise HTTPException(status_code=409, detail="Этот e-mail уже зарегистрирован")
    return {"token": store.create_session(user["id"]), "user": {"email": user["email"]}}


@plans_router.post("/auth/login")
def login(body: Credentials, store=Depends(get_store)) -> dict:
    email = normalize_email(body.email)
    user = store.find_user(email) if email else None
    stored = user["password_hash"] if user else _DUMMY_HASH
    if not verify_password(body.password, stored) or user is None:
        raise HTTPException(status_code=401, detail="Неверный e-mail или пароль")
    return {"token": store.create_session(user["id"]), "user": {"email": user["email"]}}


@plans_router.get("/auth/me")
def me(user: dict = Depends(current_user)) -> dict:
    return {"email": user["email"]}


@plans_router.post("/auth/logout", status_code=204)
def logout(request: Request, _user: dict = Depends(current_user), store=Depends(get_store)) -> Response:
    token = _bearer(request)
    if token:
        store.delete_session(token)
    return Response(status_code=204)


# --- планы -----------------------------------------------------------------


@plans_router.get("/plans")
def list_plans(user: dict = Depends(current_user), store=Depends(get_store)) -> list[dict]:
    return store.list_plans(user["id"])


@plans_router.post("/plans", status_code=201)
def create_plan(
    body: PlanCreate,
    request: Request,
    user: dict = Depends(current_user),
    store=Depends(get_store),
) -> dict:
    title = body.title.strip()
    if not title:
        raise HTTPException(status_code=422, detail="Пустое название плана")
    catalog = request.app.state.catalog
    service_ids = list(dict.fromkeys(body.service_ids))
    for service_id in service_ids:
        service = catalog.get(service_id)
        if service is None or service.status == "черновик":
            raise HTTPException(status_code=422, detail=f"Неизвестная услуга: {service_id}")
    return store.create_plan(user["id"], title, service_ids)


@plans_router.put("/plans/{plan_id}/services/{service_id}/done")
def set_done(
    body: DoneItems,
    request: Request,
    plan_id: int = Path(ge=1, le=2**62),
    service_id: str = Path(max_length=200),
    user: dict = Depends(current_user),
    store=Depends(get_store),
) -> dict:
    service = request.app.state.catalog.get(service_id)
    if service is None:
        raise HTTPException(status_code=404, detail="Услуга не найдена")
    total = len(service.checklist)
    items = sorted({index for index in body.items if 0 <= index < total})
    if not store.set_done(user["id"], plan_id, service_id, items):
        raise HTTPException(status_code=404, detail="План не найден")
    return {"done": items}


@plans_router.delete("/plans/{plan_id}", status_code=204)
def delete_plan(
    plan_id: int = Path(ge=1, le=2**62),
    user: dict = Depends(current_user),
    store=Depends(get_store),
) -> Response:
    if not store.delete_plan(user["id"], plan_id):
        raise HTTPException(status_code=404, detail="План не найден")
    return Response(status_code=204)
