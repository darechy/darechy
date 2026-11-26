"""Хранилище необязательных аккаунтов и планов в Postgres.

psycopg импортируется лениво: без драйвера и без базы остальной API работает,
а ручки аккаунтов и планов отвечают 503.
"""

import logging
import threading
from datetime import datetime, timedelta, timezone

from app.plans.security import new_token, token_hash

logger = logging.getLogger(__name__)

SESSION_DAYS = 30

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id BIGSERIAL PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS user_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS plans (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS plan_services (
    plan_id BIGINT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
    service_id TEXT NOT NULL,
    position INT NOT NULL,
    done_items INT[] NOT NULL DEFAULT '{}',
    PRIMARY KEY (plan_id, service_id)
);
CREATE INDEX IF NOT EXISTS plans_user_idx ON plans (user_id, created_at DESC);
"""


def _assemble(plans: list[dict], rows: list[dict]) -> list[dict]:
    grouped: dict[int, list[dict]] = {}
    for row in rows:
        grouped.setdefault(row["plan_id"], []).append(
            {"service_id": row["service_id"], "done": list(row["done_items"])}
        )
    return [
        {
            "id": str(plan["id"]),
            "title": plan["title"],
            "created_at": plan["created_at"].isoformat(),
            "services": grouped.get(plan["id"], []),
        }
        for plan in plans
    ]


class PlanStore:
    def __init__(self, database_url: str) -> None:
        self.database_url = database_url
        self._ready = False
        self._lock = threading.Lock()

    def _connect(self):
        import psycopg
        from psycopg.rows import dict_row

        return psycopg.connect(self.database_url, connect_timeout=3, row_factory=dict_row)

    def ensure_ready(self) -> bool:
        """Создаёт таблицы при первом удачном подключении. Недоступная база — не ошибка запуска."""
        if self._ready:
            return True
        with self._lock:
            if self._ready:
                return True
            try:
                with self._connect() as conn:
                    conn.execute(SCHEMA)
                self._ready = True
                logger.info("Postgres: таблицы аккаунтов и планов готовы")
            except Exception as exc:  # нет драйвера, нет базы, неверный пароль
                logger.warning("Postgres недоступен, аккаунты и планы отключены: %s", exc)
        return self._ready

    # --- пользователи и сессии ---------------------------------------------

    def create_user(self, email: str, password_hash: str) -> dict | None:
        with self._connect() as conn:
            return conn.execute(
                "INSERT INTO users (email, password_hash) VALUES (%s, %s) "
                "ON CONFLICT (email) DO NOTHING RETURNING id, email",
                (email, password_hash),
            ).fetchone()

    def find_user(self, email: str) -> dict | None:
        with self._connect() as conn:
            return conn.execute(
                "SELECT id, email, password_hash FROM users WHERE email = %s", (email,)
            ).fetchone()

    def create_session(self, user_id: int) -> str:
        token = new_token()
        expires = datetime.now(timezone.utc) + timedelta(days=SESSION_DAYS)
        with self._connect() as conn:
            conn.execute("DELETE FROM user_sessions WHERE expires_at < now()")
            conn.execute(
                "INSERT INTO user_sessions (token_hash, user_id, expires_at) VALUES (%s, %s, %s)",
                (token_hash(token), user_id, expires),
            )
        return token

    def user_for_token(self, token: str) -> dict | None:
        with self._connect() as conn:
            return conn.execute(
                "SELECT u.id, u.email FROM user_sessions s JOIN users u ON u.id = s.user_id "
                "WHERE s.token_hash = %s AND s.expires_at > now()",
                (token_hash(token),),
            ).fetchone()

    def delete_session(self, token: str) -> None:
        with self._connect() as conn:
            conn.execute("DELETE FROM user_sessions WHERE token_hash = %s", (token_hash(token),))

    # --- планы ---------------------------------------------------------------

    def list_plans(self, user_id: int) -> list[dict]:
        with self._connect() as conn:
            plans = conn.execute(
                "SELECT id, title, created_at FROM plans WHERE user_id = %s "
                "ORDER BY created_at DESC, id DESC",
                (user_id,),
            ).fetchall()
            if not plans:
                return []
            rows = conn.execute(
                "SELECT plan_id, service_id, done_items FROM plan_services "
                "WHERE plan_id = ANY(%s) ORDER BY plan_id, position",
                ([plan["id"] for plan in plans],),
            ).fetchall()
        return _assemble(plans, rows)

    def create_plan(self, user_id: int, title: str, service_ids: list[str]) -> dict:
        with self._connect() as conn:
            plan = conn.execute(
                "INSERT INTO plans (user_id, title) VALUES (%s, %s) RETURNING id, title, created_at",
                (user_id, title),
            ).fetchone()
            with conn.cursor() as cur:
                cur.executemany(
                    "INSERT INTO plan_services (plan_id, service_id, position) VALUES (%s, %s, %s)",
                    [(plan["id"], sid, position) for position, sid in enumerate(service_ids)],
                )
        rows = [{"plan_id": plan["id"], "service_id": sid, "done_items": []} for sid in service_ids]
        return _assemble([plan], rows)[0]

    def set_done(self, user_id: int, plan_id: int, service_id: str, items: list[int]) -> bool:
        with self._connect() as conn:
            updated = conn.execute(
                "UPDATE plan_services ps SET done_items = %s::int[] FROM plans p "
                "WHERE ps.plan_id = p.id AND p.user_id = %s AND ps.plan_id = %s AND ps.service_id = %s",
                (items, user_id, plan_id, service_id),
            ).rowcount
            if updated:
                conn.execute("UPDATE plans SET updated_at = now() WHERE id = %s", (plan_id,))
        return bool(updated)

    def delete_plan(self, user_id: int, plan_id: int) -> bool:
        with self._connect() as conn:
            return conn.execute(
                "DELETE FROM plans WHERE id = %s AND user_id = %s", (plan_id, user_id)
            ).rowcount > 0
