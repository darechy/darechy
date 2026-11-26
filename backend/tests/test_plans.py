from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.plan_routes import plans_router
from app.plans.security import hash_password, normalize_email, verify_password


class FakeCatalog:
    def __init__(self) -> None:
        self.items = {
            "svc-a": SimpleNamespace(status="проверена", checklist=[1, 2, 3]),
            "svc-draft": SimpleNamespace(status="черновик", checklist=[]),
        }

    def get(self, service_id: str):
        return self.items.get(service_id)


class FakeStore:
    """Память вместо Postgres: тесты не требуют базы."""

    def __init__(self) -> None:
        self.users: dict[str, dict] = {}
        self.sessions: dict[str, int] = {}
        self.plans: dict[int, dict] = {}
        self.owners: dict[int, int] = {}

    def ensure_ready(self) -> bool:
        return True

    def create_user(self, email, password_hash):
        if email in self.users:
            return None
        user = {"id": len(self.users) + 1, "email": email, "password_hash": password_hash}
        self.users[email] = user
        return {"id": user["id"], "email": email}

    def find_user(self, email):
        return self.users.get(email)

    def create_session(self, user_id):
        token = f"token-{len(self.sessions)}"
        self.sessions[token] = user_id
        return token

    def user_for_token(self, token):
        user_id = self.sessions.get(token)
        for user in self.users.values():
            if user["id"] == user_id:
                return {"id": user["id"], "email": user["email"]}
        return None

    def delete_session(self, token):
        self.sessions.pop(token, None)

    def list_plans(self, user_id):
        return [self.plans[i] for i in self.plans if self.owners[i] == user_id]

    def create_plan(self, user_id, title, service_ids):
        plan_id = len(self.plans) + 1
        plan = {
            "id": str(plan_id),
            "title": title,
            "created_at": "2026-01-01T00:00:00+00:00",
            "services": [{"service_id": sid, "done": []} for sid in service_ids],
        }
        self.plans[plan_id] = plan
        self.owners[plan_id] = user_id
        return plan

    def set_done(self, user_id, plan_id, service_id, items):
        if self.owners.get(plan_id) != user_id:
            return False
        for service in self.plans[plan_id]["services"]:
            if service["service_id"] == service_id:
                service["done"] = items
                return True
        return False

    def delete_plan(self, user_id, plan_id):
        if self.owners.get(plan_id) != user_id:
            return False
        del self.plans[plan_id]
        del self.owners[plan_id]
        return True


def make_client() -> TestClient:
    app = FastAPI()
    app.include_router(plans_router)
    app.state.plans = FakeStore()
    app.state.catalog = FakeCatalog()
    return TestClient(app)


def register(client: TestClient, email="user@example.com", password="correct-horse"):
    return client.post("/api/auth/register", json={"email": email, "password": password})


def test_password_hash_roundtrip() -> None:
    stored = hash_password("correct-horse")
    assert stored.startswith("scrypt$")
    assert verify_password("correct-horse", stored)
    assert not verify_password("wrong-horse", stored)
    assert not verify_password("correct-horse", "broken")


def test_email_is_normalized() -> None:
    assert normalize_email("  User@Example.COM ") == "user@example.com"
    assert normalize_email("not-an-email") is None


def test_register_plan_flow() -> None:
    client = make_client()
    response = register(client, email="User@Example.com")
    assert response.status_code == 200
    assert response.json()["user"]["email"] == "user@example.com"
    headers = {"Authorization": f"Bearer {response.json()['token']}"}

    assert client.get("/api/auth/me", headers=headers).json() == {"email": "user@example.com"}

    created = client.post(
        "/api/plans",
        json={"title": "Переезд", "service_ids": ["svc-a", "svc-a"]},
        headers=headers,
    )
    assert created.status_code == 201
    plan = created.json()
    assert [s["service_id"] for s in plan["services"]] == ["svc-a"]

    done = client.put(
        f"/api/plans/{plan['id']}/services/svc-a/done",
        json={"items": [2, 0, 0, 9]},
        headers=headers,
    )
    assert done.json() == {"done": [0, 2]}
    assert client.get("/api/plans", headers=headers).json()[0]["services"][0]["done"] == [0, 2]

    assert client.delete(f"/api/plans/{plan['id']}", headers=headers).status_code == 204
    assert client.get("/api/plans", headers=headers).json() == []


def test_duplicate_email_and_bad_login() -> None:
    client = make_client()
    assert register(client).status_code == 200
    assert register(client).status_code == 409
    bad = client.post("/api/auth/login", json={"email": "user@example.com", "password": "wrong-horse"})
    assert bad.status_code == 401
    unknown = client.post("/api/auth/login", json={"email": "nobody@example.com", "password": "wrong-horse"})
    assert unknown.status_code == 401
    good = client.post("/api/auth/login", json={"email": "user@example.com", "password": "correct-horse"})
    assert good.status_code == 200


def test_plans_require_login_and_valid_input() -> None:
    client = make_client()
    assert client.get("/api/plans").status_code == 401
    assert register(client, password="short").status_code == 422
    assert register(client, email="bad").status_code == 422

    token = register(client).json()["token"]
    headers = {"Authorization": f"Bearer {token}"}
    draft = client.post("/api/plans", json={"title": "X", "service_ids": ["svc-draft"]}, headers=headers)
    assert draft.status_code == 422
    unknown = client.post("/api/plans", json={"title": "X", "service_ids": ["nope"]}, headers=headers)
    assert unknown.status_code == 422


def test_plans_are_private_to_their_owner() -> None:
    client = make_client()
    first = {"Authorization": f"Bearer {register(client).json()['token']}"}
    second = {"Authorization": f"Bearer {register(client, email='other@example.com').json()['token']}"}
    plan = client.post("/api/plans", json={"title": "Мой", "service_ids": ["svc-a"]}, headers=first).json()

    assert client.get("/api/plans", headers=second).json() == []
    assert client.delete(f"/api/plans/{plan['id']}", headers=second).status_code == 404
    foreign = client.put(
        f"/api/plans/{plan['id']}/services/svc-a/done", json={"items": [0]}, headers=second
    )
    assert foreign.status_code == 404


def test_logout_invalidates_token() -> None:
    client = make_client()
    token = register(client).json()["token"]
    headers = {"Authorization": f"Bearer {token}"}
    assert client.post("/api/auth/logout", headers=headers).status_code == 204
    assert client.get("/api/auth/me", headers=headers).status_code == 401
