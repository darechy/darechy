from app.plans.store import PlanStore

DEAD_PG = "postgresql://nobody:nobody@127.0.0.1:1/none"


def test_sqlite_backend_roundtrip(tmp_path) -> None:
    store = PlanStore(DEAD_PG, sqlite_path=tmp_path / "plans.sqlite3", backend="sqlite")
    assert store.ensure_ready()
    assert store.backend_name == "sqlite"

    user = store.create_user("a@b.co", "hash")
    assert user and user["email"] == "a@b.co"
    assert store.create_user("a@b.co", "hash") is None
    assert store.find_user("a@b.co")["password_hash"] == "hash"

    token = store.create_session(user["id"])
    assert store.user_for_token(token)["email"] == "a@b.co"

    plan = store.create_plan(user["id"], "Переезд", ["s1", "s2"])
    plan_id = int(plan["id"])
    assert [s["service_id"] for s in plan["services"]] == ["s1", "s2"]
    assert store.set_done(user["id"], plan_id, "s1", [0, 2])
    assert not store.set_done(user["id"] + 1, plan_id, "s1", [1])

    listed = store.list_plans(user["id"])
    assert listed[0]["services"][0]["done"] == [0, 2]
    assert listed[0]["services"][1]["done"] == []

    assert store.delete_plan(user["id"], plan_id)
    assert store.list_plans(user["id"]) == []

    store.delete_session(token)
    assert store.user_for_token(token) is None


def test_auto_falls_back_to_sqlite_when_postgres_is_down(tmp_path) -> None:
    store = PlanStore(DEAD_PG, sqlite_path=tmp_path / "plans.sqlite3", backend="auto")
    assert store.ensure_ready()
    assert store.backend_name == "sqlite"
