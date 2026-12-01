"""Хранилище необязательных аккаунтов и планов.

Основной бэкенд — Postgres (DATABASE_URL). Если Postgres или драйвер psycopg
недоступны, режим auto переключается на локальный файл SQLite
(infra/data/plans.sqlite3): аккаунты и планы работают без Docker. Выбор делается
при первом обращении и держится до перезапуска API; данные между бэкендами
не переносятся.
"""

import json
import logging
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

from app.core.config import REPO_DIR
from app.plans.security import new_token, token_hash

logger = logging.getLogger(__name__)

SESSION_DAYS = 30
DEFAULT_SQLITE = REPO_DIR / "infra" / "data" / "plans.sqlite3"

PG_SCHEMA = """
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
CREATE TABLE IF NOT EXISTS deep_usage (
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    used INTEGER NOT NULL,
    PRIMARY KEY (user_id, day)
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

SQLITE_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS user_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS deep_usage (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    used INTEGER NOT NULL,
    PRIMARY KEY (user_id, day)
);
CREATE TABLE IF NOT EXISTS plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS plan_services (
    plan_id INTEGER NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
    service_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    done_items TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (plan_id, service_id)
);
CREATE INDEX IF NOT EXISTS plans_user_idx ON plans (user_id, created_at DESC);
"""


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _assemble(plans: list[dict], rows: list[dict]) -> list[dict]:
    grouped: dict[int, list[dict]] = {}
    for row in rows:
        grouped.setdefault(row["plan_id"], []).append(
            {"service_id": row["service_id"], "done": list(row["done_items"])}
        )
    result = []
    for plan in plans:
        created = plan["created_at"]
        result.append(
            {
                "id": str(plan["id"]),
                "title": plan["title"],
                "created_at": created.isoformat() if hasattr(created, "isoformat") else str(created),
                "services": grouped.get(plan["id"], []),
            }
        )
    return result


class _PgBackend:
    name = "postgres"

    def __init__(self, database_url: str) -> None:
        self.database_url = database_url

    def _connect(self):
        import psycopg
        from psycopg.rows import dict_row

        return psycopg.connect(self.database_url, connect_timeout=3, row_factory=dict_row)

    def init(self) -> None:
        with self._connect() as conn:
            conn.execute(PG_SCHEMA)

    def take_deep_slot(self, user_id: int, day: str, limit: int) -> bool:
        with self._connect() as conn:
            return conn.execute(
                "INSERT INTO deep_usage (user_id, day, used) VALUES (%s, %s, 1) "
                "ON CONFLICT (user_id, day) DO UPDATE SET used = deep_usage.used + 1 "
                "WHERE deep_usage.used < %s RETURNING used",
                (user_id, day, limit),
            ).fetchone() is not None

    def deep_used(self, user_id: int, day: str) -> int:
        with self._connect() as conn:
            row = conn.execute("SELECT used FROM deep_usage WHERE user_id = %s AND day = %s",
                               (user_id, day)).fetchone()
            return row["used"] if row else 0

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
        expires = _now() + timedelta(days=SESSION_DAYS)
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


class _SqliteBackend:
    name = "sqlite"

    def __init__(self, path: Path) -> None:
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self._tx() as conn:
            conn.executescript(SQLITE_SCHEMA)

    @contextmanager
    def _tx(self):
        conn = sqlite3.connect(self.path, timeout=5)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        try:
            with conn:
                yield conn
        finally:
            conn.close()

    def take_deep_slot(self, user_id: int, day: str, limit: int) -> bool:
        with self._tx() as conn:
            return conn.execute(
                "INSERT INTO deep_usage (user_id, day, used) VALUES (?, ?, 1) "
                "ON CONFLICT (user_id, day) DO UPDATE SET used = deep_usage.used + 1 "
                "WHERE deep_usage.used < ? RETURNING used",
                (user_id, day, limit),
            ).fetchone() is not None

    def deep_used(self, user_id: int, day: str) -> int:
        with self._tx() as conn:
            row = conn.execute("SELECT used FROM deep_usage WHERE user_id = ? AND day = ?",
                               (user_id, day)).fetchone()
            return row["used"] if row else 0

    def create_user(self, email: str, password_hash: str) -> dict | None:
        with self._tx() as conn:
            cur = conn.execute(
                "INSERT OR IGNORE INTO users (email, password_hash, created_at) VALUES (?, ?, ?)",
                (email, password_hash, _now().isoformat()),
            )
            if cur.rowcount == 0:
                return None
            return {"id": cur.lastrowid, "email": email}

    def find_user(self, email: str) -> dict | None:
        with self._tx() as conn:
            row = conn.execute(
                "SELECT id, email, password_hash FROM users WHERE email = ?", (email,)
            ).fetchone()
        return dict(row) if row else None

    def create_session(self, user_id: int) -> str:
        token = new_token()
        now = _now()
        expires = now + timedelta(days=SESSION_DAYS)
        with self._tx() as conn:
            conn.execute("DELETE FROM user_sessions WHERE expires_at < ?", (now.isoformat(),))
            conn.execute(
                "INSERT INTO user_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
                (token_hash(token), user_id, expires.isoformat()),
            )
        return token

    def user_for_token(self, token: str) -> dict | None:
        with self._tx() as conn:
            row = conn.execute(
                "SELECT u.id, u.email FROM user_sessions s JOIN users u ON u.id = s.user_id "
                "WHERE s.token_hash = ? AND s.expires_at > ?",
                (token_hash(token), _now().isoformat()),
            ).fetchone()
        return dict(row) if row else None

    def delete_session(self, token: str) -> None:
        with self._tx() as conn:
            conn.execute("DELETE FROM user_sessions WHERE token_hash = ?", (token_hash(token),))

    def list_plans(self, user_id: int) -> list[dict]:
        with self._tx() as conn:
            plans = [
                dict(row)
                for row in conn.execute(
                    "SELECT id, title, created_at FROM plans WHERE user_id = ? "
                    "ORDER BY created_at DESC, id DESC",
                    (user_id,),
                ).fetchall()
            ]
            if not plans:
                return []
            marks = ",".join("?" * len(plans))
            rows = [
                {
                    "plan_id": row["plan_id"],
                    "service_id": row["service_id"],
                    "done_items": json.loads(row["done_items"]),
                }
                for row in conn.execute(
                    f"SELECT plan_id, service_id, done_items FROM plan_services "
                    f"WHERE plan_id IN ({marks}) ORDER BY plan_id, position",
                    [plan["id"] for plan in plans],
                ).fetchall()
            ]
        return _assemble(plans, rows)

    def create_plan(self, user_id: int, title: str, service_ids: list[str]) -> dict:
        now = _now().isoformat()
        with self._tx() as conn:
            cur = conn.execute(
                "INSERT INTO plans (user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
                (user_id, title, now, now),
            )
            plan_id = cur.lastrowid
            conn.executemany(
                "INSERT INTO plan_services (plan_id, service_id, position) VALUES (?, ?, ?)",
                [(plan_id, sid, position) for position, sid in enumerate(service_ids)],
            )
        plan = {"id": plan_id, "title": title, "created_at": now}
        rows = [{"plan_id": plan_id, "service_id": sid, "done_items": []} for sid in service_ids]
        return _assemble([plan], rows)[0]

    def set_done(self, user_id: int, plan_id: int, service_id: str, items: list[int]) -> bool:
        with self._tx() as conn:
            cur = conn.execute(
                "UPDATE plan_services SET done_items = ? WHERE plan_id = ? AND service_id = ? "
                "AND plan_id IN (SELECT id FROM plans WHERE user_id = ?)",
                (json.dumps(items), plan_id, service_id, user_id),
            )
            updated = cur.rowcount
            if updated:
                conn.execute(
                    "UPDATE plans SET updated_at = ? WHERE id = ?", (_now().isoformat(), plan_id)
                )
        return bool(updated)

    def delete_plan(self, user_id: int, plan_id: int) -> bool:
        with self._tx() as conn:
            return conn.execute(
                "DELETE FROM plans WHERE id = ? AND user_id = ?", (plan_id, user_id)
            ).rowcount > 0


class PlanStore:
    """Фасад: выбирает бэкенд при первом обращении и делегирует ему вызовы."""

    def __init__(
        self,
        database_url: str,
        sqlite_path: Path | str | None = None,
        backend: str = "auto",
    ) -> None:
        self.database_url = database_url
        self.sqlite_path = Path(sqlite_path) if sqlite_path else DEFAULT_SQLITE
        self.mode = backend if backend in ("auto", "postgres", "sqlite") else "auto"
        self.backend_name = ""
        self._impl = None
        self._lock = threading.Lock()

    def ensure_ready(self) -> bool:
        if self._impl is not None:
            return True
        with self._lock:
            if self._impl is not None:
                return True
            if self.mode in ("auto", "postgres"):
                try:
                    pg = _PgBackend(self.database_url)
                    pg.init()
                    self._use(pg)
                    return True
                except Exception as exc:  # нет драйвера, нет базы, неверный пароль
                    logger.warning("Postgres недоступен: %s", exc)
            if self.mode in ("auto", "sqlite"):
                try:
                    self._use(_SqliteBackend(self.sqlite_path))
                    return True
                except Exception as exc:
                    logger.warning("SQLite недоступен: %s", exc)
        return False

    def _use(self, impl) -> None:
        self._impl = impl
        self.backend_name = impl.name
        if impl.name == "sqlite":
            logger.warning(
                "Аккаунты и планы хранятся в SQLite (%s): Postgres не подключён.", self.sqlite_path
            )
        else:
            logger.info("Аккаунты и планы хранятся в Postgres")

    def __getattr__(self, name: str):
        impl = self.__dict__.get("_impl")
        if impl is None or name.startswith("_"):
            raise AttributeError(name)
        return getattr(impl, name)
