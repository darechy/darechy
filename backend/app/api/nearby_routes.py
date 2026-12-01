"""Госучреждения рядом.

Источники данных, по порядку:
1) 2ГИС Places API, если задан ключ TWOGIS_API_KEY. Возвращает только действующие организации
   (закрытые в выдачу не попадают). Каждый ответ дополнительно фильтруется по названию.
   График работы отдаётся в элементе дважды: текстом (tags.opening_hours) и структурой (schedule: is24x7 + week от Пн до Вс).
2) Если ключа нет, 2ГИС недоступен или ничего не нашёл — OpenStreetMap через зеркала Overpass.
Ответ кэшируется на сутки по сетке координат (~2 км), если все источники недоступны, отдаётся прошлый
удачный ответ (до 14 дней) с признаком stale. Ключ из backend/.env в браузер не попадает.

Overpass: зеркала опрашиваются со сдвигом по времени (первое сразу, остальные через STAGGER секунд), побеждает
первое успешное, ожидание всегда конечно. Список зеркал можно переопределить переменной OVERPASS_URLS.
Переменные читаются из окружения или из файла backend/.env. Кэш живёт в памяти процесса.
"""
from __future__ import annotations

import asyncio
import logging
import math
import os
import re
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, HTTPException, Query

logger = logging.getLogger(__name__)

nearby_router = APIRouter(prefix="/api")

ENV_FILE = Path(__file__).resolve().parents[2] / ".env"

# Порядок важен: чем раньше зеркало, тем раньше оно получает запрос.
DEFAULT_MIRRORS = (
    "https://ovp.dresel.systems/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
)

# Названия госучреждений для Overpass. Регистр учитываем вручную ([Пп]), чтобы не включать дорогой флаг.
OSM_NAME = (
    "ЖЭС|ЖРЭО|ЖРЭУ|ЗАГС|[Жж]илищн|[Жж]ыллёв|[Пп]аспортн|[Пп]ашпартн|[Гг]ражданству и миграции|"
    "[Вв]оенкомат|[Вв]аенкамат|[Вв]оенн.*[Кк]омиссариат|[Вв]аенн.*[Кк]амісарыят|"
    "[Ии]сполком|[Вв]ыканкам|[Ии]сполнительн.*[Кк]омитет|[Вв]ыканаўч.*[Кк]амітэт|"
    "[Аа]дминистрация .*[Рр]айона|[Аа]дміністрацыя .*[Рр]аёна|"
    "[Нн]алогов.*[Ии]нспекц|[Пп]адатков.*[Іі]нспекц|[Ии]нспекци.*МНС|[Іі]нспекцыя.*МНС|[Мм]инистерств.* по налогам|"
    "[Сс]оциальн.*[Зз]ащит|[Сс]ацыяльн.*[Аа]барон|[Зз]анятост|[Зз]анятасц|ФСЗН"
)

# Категории для 2ГИС: текст запроса и жёсткий фильтр по названию, чтобы отсеять постороннее.
TWOGIS_QUERIES = (
    ("zhes", "ЖЭС"),
    ("zhes", "ЖРЭО"),
    ("passport", "паспортный стол"),
    ("passport", "отдел по гражданству и миграции"),
    ("military", "военный комиссариат"),
    ("military", "военкомат"),
    ("exec", "исполком"),
    ("exec", "администрация района"),
    ("zags", "ЗАГС"),
    ("tax", "налоговая инспекция"),
    ("tax", "инспекция по налогам и сборам"),
    ("social", "управление по труду и социальной защите"),
    ("social", "центр занятости"),
)
CATEGORY_NAME = {
    "zhes": re.compile(r"жэс|жрэо|жрэу|жилищн|жыллёв|жыллев", re.I),
    "passport": re.compile(
        r"паспортн|пашпартн|отдел\S*\s+по\s+гражданству\s+и\s+миграции|аддзел\S*\s+па\s+грамадзянстве\s+і\s+міграцыі", re.I
    ),
    "military": re.compile(r"военкомат|ваенкамат|(военн|ваенн)\S*\s+(комиссариат|камісарыят)", re.I),
    "exec": re.compile(
        r"исполком|выканкам|(исполнительн|выканаўч)\S*\s+(комитет|камітэт)|администрация\s+\S+\s+района|адміністрацыя\s+\S+\s+раёна", re.I
    ),
    "zags": re.compile(r"загс|регистрации актов гражданского состояния|рэгістрацыі актаў грамадзянскага стану", re.I),
    "tax": re.compile(
        r"налогов\S*\s+инспекц|падатков\S*\s+інспекц|инспекци\S*\s+министерств\S*\s+по\s+налогам|інспекцы\S*\s+міністэрств\S*\s+па\s+падатках|инспекци\S*.*мнс|інспекцы\S*.*мнс", re.I
    ),
    "social": re.compile(r"социальн\S*\s+защит|сацыяльн\S*\s+абарон|занятост|занятасц|фсзн", re.I),
}
# Служебные подразделения, которые не принимают граждан (центры обработки данных).
EXCLUDE_NAME = re.compile(r"центр обработки данных|цэнтр апрацоўкі даных", re.I)
TWOGIS_URL = "https://catalog.api.2gis.com/3.0/items"
TWOGIS_PAGE_SIZE = 10  # демо-ключ 2ГИС принимает page_size только от 1 до 10
TWOGIS_TIMEOUT = 10.0  # секунд на один запрос к 2ГИС
TWOGIS_DEADLINE = 15.0  # секунд на все запросы к 2ГИС вместе
TWOGIS_PARALLEL = 6
WEEK = (("Mon", "Пн"), ("Tue", "Вт"), ("Wed", "Ср"), ("Thu", "Чт"), ("Fri", "Пт"), ("Sat", "Сб"), ("Sun", "Вс"))

USER_AGENT = "DaRechy/0.2 (portal of public services of Belarus; educational project)"
FRESH_SECONDS = 24 * 3600
STALE_SECONDS = 14 * 24 * 3600
GRID = 0.02  # шаг сетки кэша в градусах, ~2 км
MAX_SEARCH_RADIUS = 8000  # м
EXTRA_RADIUS = 1500  # запас, чтобы округление точки не теряло объекты
MAX_ELEMENTS = 500  # лимит объектов в ответе Overpass
MAX_CACHE = 300
MIRROR_TIMEOUT = 16.0  # секунд на один запрос к зеркалу Overpass
STAGGER = 1.0  # пауза перед запросом к каждому следующему зеркалу
ROUNDS = 2  # сколько кругов по зеркалам, если все ответили ошибкой
ROUND_PAUSE = 1.5
# Прямоугольник Беларуси с запасом: юг, север, запад, восток.
BELARUS = (51.0, 56.5, 23.0, 33.0)

CacheKey = tuple[float, float, int]
_cache: dict[CacheKey, tuple[float, list[dict[str, Any]], str]] = {}
_locks: dict[CacheKey, asyncio.Lock] = {}


class _MirrorError(Exception):
    pass


def _now() -> float:
    return time.time()


def _env(name: str) -> str:
    """Переменная из окружения или из backend/.env (без дополнительных библиотек)."""
    value = os.getenv(name, "").strip()
    if value:
        return value
    try:
        for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, raw = line.partition("=")
            if key.strip() == name:
                return raw.strip().strip('"').strip("'")
    except OSError:
        pass
    return ""


def twogis_key() -> str:
    return _env("TWOGIS_API_KEY")


def mirrors() -> list[str]:
    urls = [item.strip() for item in _env("OVERPASS_URLS").split(",") if item.strip()]
    return urls or list(DEFAULT_MIRRORS)


def build_query(lat: float, lon: float, radius: int) -> str:
    """Лёгкий запрос Overpass: bbox вокруг точки, муниципальные теги и названия госучреждений."""
    d_lat = radius / 111_320
    d_lon = radius / (111_320 * max(math.cos(math.radians(lat)), 0.2))
    bbox = f"{lat - d_lat:.5f},{lon - d_lon:.5f},{lat + d_lat:.5f},{lon + d_lon:.5f}"
    return (
        f"[out:json][timeout:15][bbox:{bbox}];("
        'nwr["amenity"~"^(townhall|register_office)$"];'
        f'nwr["name"~"{OSM_NAME}"];'
        f");out tags center {MAX_ELEMENTS};"
    )


# ---------- 2ГИС ----------


def _schedule_text(schedule: Any) -> str:
    """График из ответа 2ГИС в короткую строку: «Пн–Пт 09:00–18:00»."""
    if not isinstance(schedule, dict):
        return ""
    if schedule.get("is_24x7"):
        return "круглосуточно"
    groups: list[list[str]] = []
    current: list[str] | None = None
    for key, label in WEEK:
        day = schedule.get(key)
        hours = day.get("working_hours") if isinstance(day, dict) else None
        text = ", ".join(
            f"{item.get('from')}–{item.get('to')}"
            for item in (hours or [])
            if isinstance(item, dict) and item.get("from") and item.get("to")
        )
        if text and current and current[2] == text:
            current[1] = label
        elif text:
            current = [label, label, text]
            groups.append(current)
        else:
            current = None
    return "; ".join(f"{a}–{b} {t}" if a != b else f"{a} {t}" for a, b, t in groups)


def _week_ranges(schedule: Any) -> dict[str, Any] | None:
    """График 2ГИС в структуре для фронтенда: {is24x7, week}, где week — 7 дней (Пн..Вс), в каждом список [с, до]."""
    if not isinstance(schedule, dict):
        return None
    if schedule.get("is_24x7"):
        return {"is24x7": True, "week": []}
    week: list[list[list[str]]] = []
    for key, _label in WEEK:
        day = schedule.get(key)
        hours = day.get("working_hours") if isinstance(day, dict) else None
        week.append(
            [
                [str(item["from"]), str(item["to"])]
                for item in (hours or [])
                if isinstance(item, dict) and item.get("from") and item.get("to")
            ]
        )
    if not any(week):
        return None
    return {"is24x7": False, "week": week}


def _to_element(item: dict[str, Any], category: str) -> dict[str, Any] | None:
    """Объект 2ГИС → элемент в формате OSM, который понимает фронтенд. Посторонние названия отсеиваются."""
    name = str(item.get("name") or "").strip()
    point = item.get("point")
    if not name or not isinstance(point, dict):
        return None
    if not CATEGORY_NAME[category].search(name) or EXCLUDE_NAME.search(name):
        return None
    lat, lon = point.get("lat"), point.get("lon")
    if not isinstance(lat, (int, float)) or not isinstance(lon, (int, float)):
        return None
    tags = {
        "name": name,
        "addr:street": str(item.get("address_name") or ""),
        "opening_hours": _schedule_text(item.get("schedule")),
        "dr_cat": category,
        "dr_source": "2gis",
    }
    element: dict[str, Any] = {
        "type": "2gis",
        "id": str(item.get("id") or f"{lat},{lon}"),
        "lat": lat,
        "lon": lon,
        "tags": tags,
    }
    week = _week_ranges(item.get("schedule"))
    if week:
        element["schedule"] = week
    return element


async def _ask_2gis(
    client: httpx.AsyncClient, key: str, category: str, text: str, lat: float, lon: float, radius: int
) -> list[dict[str, Any]]:
    params = {
        "key": key,
        "q": text,
        "point": f"{lon},{lat}",
        "radius": min(radius, 50000),
        "type": "branch",
        "sort": "distance",
        "page_size": TWOGIS_PAGE_SIZE,
        "fields": "items.point,items.schedule",
        "locale": "ru_BY",
    }
    try:
        response = await client.get(TWOGIS_URL, params=params)
        body = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise _MirrorError(f"2gis '{text}': {type(exc).__name__}") from exc
    meta = body.get("meta") if isinstance(body, dict) else None
    code = meta.get("code") if isinstance(meta, dict) else response.status_code
    if code == 404:  # ничего не найдено
        return []
    if code != 200:
        message = (meta or {}).get("error", {}).get("message", "") if isinstance(meta, dict) else ""
        raise _MirrorError(f"2gis '{text}': код {code} {message}".strip())
    items = ((body.get("result") or {}).get("items")) or []
    elements = [_to_element(item, category) for item in items if isinstance(item, dict)]
    return [element for element in elements if element]


async def query_2gis(key: str, lat: float, lon: float, radius: int) -> list[dict[str, Any]]:
    """Действующие госучреждения рядом из 2ГИС. Ошибка полностью — RuntimeError (вызывающий перейдёт на OSM)."""
    timeout = httpx.Timeout(TWOGIS_TIMEOUT, connect=5.0)
    semaphore = asyncio.Semaphore(TWOGIS_PARALLEL)

    async with httpx.AsyncClient(timeout=timeout, headers={"User-Agent": USER_AGENT}) as client:

        async def run(category: str, text: str) -> list[dict[str, Any]]:
            async with semaphore:
                return await _ask_2gis(client, key, category, text, lat, lon, radius)

        results = await asyncio.gather(*(run(c, t) for c, t in TWOGIS_QUERIES), return_exceptions=True)

    merged: dict[str, dict[str, Any]] = {}
    errors: list[str] = []
    succeeded = 0
    for result in results:
        if isinstance(result, BaseException):
            errors.append(str(result))
            continue
        succeeded += 1
        for element in result:
            merged.setdefault(f"{element['tags']['dr_cat']}:{element['id']}", element)
    if not succeeded:
        raise RuntimeError("2ГИС: " + "; ".join(errors[:3]))
    if errors:
        logger.warning("2ГИС: часть запросов не удалась: %s", "; ".join(errors[:3]))
    return list(merged.values())


# ---------- Overpass ----------


async def _ask(
    client: httpx.AsyncClient, url: str, query: str, delay: float
) -> tuple[list[dict[str, Any]], str]:
    host = urlparse(url).netloc or url
    if delay:
        await asyncio.sleep(delay)
    try:
        response = await client.post(url, data={"data": query})
        body = response.json() if response.status_code == 200 else None
    except (httpx.HTTPError, ValueError) as exc:
        raise _MirrorError(f"{host}: {type(exc).__name__}") from exc
    if body is None:
        raise _MirrorError(f"{host}: HTTP {response.status_code}")
    elements = body.get("elements") if isinstance(body, dict) else None
    remark = str(body.get("remark", "")) if isinstance(body, dict) else ""
    if remark.startswith("runtime error") or not isinstance(elements, list):
        raise _MirrorError(f"{host}: ошибка запроса")
    return elements, host


async def query_mirrors(query: str, urls: list[str]) -> tuple[list[dict[str, Any]], str]:
    """Опрашивает зеркала со сдвигом; возвращает элементы и хост первого успешного."""
    errors: list[str] = []
    timeout = httpx.Timeout(MIRROR_TIMEOUT, connect=5.0)
    async with httpx.AsyncClient(
        timeout=timeout, headers={"User-Agent": USER_AGENT}, follow_redirects=True
    ) as client:
        for attempt in range(ROUNDS):
            if attempt:
                await asyncio.sleep(ROUND_PAUSE)
            tasks = [
                asyncio.ensure_future(_ask(client, url, query, index * STAGGER))
                for index, url in enumerate(urls)
            ]
            try:
                for future in asyncio.as_completed(tasks):
                    try:
                        return await future
                    except _MirrorError as exc:
                        errors.append(str(exc))
                        logger.warning("Overpass %s", exc)
            finally:
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
    raise RuntimeError("; ".join(errors) or "нет зеркал")


async def fetch_places(lat: float, lon: float, radius: int) -> tuple[list[dict[str, Any]], str]:
    """2ГИС (если есть ключ и он что-то нашёл), иначе OpenStreetMap."""
    key = twogis_key()
    if key:
        try:
            elements = await asyncio.wait_for(query_2gis(key, lat, lon, radius), TWOGIS_DEADLINE)
            if elements:
                return elements, "2gis"
            logger.info("2ГИС ничего не нашёл рядом с %s,%s, пробуем OpenStreetMap", lat, lon)
        except (RuntimeError, asyncio.TimeoutError) as exc:
            logger.warning("2ГИС недоступен (%s), пробуем OpenStreetMap", exc or "тайм-аут")
    return await query_mirrors(build_query(lat, lon, radius), mirrors())


def _remember(key: CacheKey, elements: list[dict[str, Any]], source: str) -> None:
    if len(_cache) >= MAX_CACHE:
        oldest = min(_cache, key=lambda item: _cache[item][0])
        _cache.pop(oldest, None)
        _locks.pop(oldest, None)
    _cache[key] = (_now(), elements, source)


@nearby_router.get("/nearby")
async def nearby(
    lat: float = Query(...),
    lon: float = Query(...),
    radius: int = Query(10000, ge=1000, le=25000),
) -> dict[str, Any]:
    south, north, west, east = BELARUS
    if not (south <= lat <= north and west <= lon <= east):
        raise HTTPException(422, "Поиск работает только по Беларуси")

    clat = round(round(lat / GRID) * GRID, 4)
    clon = round(round(lon / GRID) * GRID, 4)
    search_radius = min(radius, MAX_SEARCH_RADIUS)
    key: CacheKey = (clat, clon, search_radius)

    hit = _cache.get(key)
    if hit and _now() - hit[0] < FRESH_SECONDS:
        return {"elements": hit[1], "source": hit[2], "cached": True, "stale": False}

    lock = _locks.setdefault(key, asyncio.Lock())
    async with lock:
        hit = _cache.get(key)
        if hit and _now() - hit[0] < FRESH_SECONDS:
            return {"elements": hit[1], "source": hit[2], "cached": True, "stale": False}
        try:
            elements, source = await fetch_places(clat, clon, search_radius + EXTRA_RADIUS)
        except RuntimeError as exc:
            if hit and _now() - hit[0] < STALE_SECONDS:
                logger.warning("Источники недоступны (%s), отдаём устаревший кэш", exc)
                return {"elements": hit[1], "source": hit[2], "cached": True, "stale": True}
            raise HTTPException(502, f"Источники данных недоступны: {exc}") from exc
        _remember(key, elements, source)
        logger.info("Госучреждения: %s, объектов %d, точка %s,%s", source, len(elements), clat, clon)
        return {"elements": elements, "source": source, "cached": False, "stale": False}
