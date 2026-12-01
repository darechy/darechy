"""Госучреждения рядом: данные OpenStreetMap через зеркала Overpass с кэшем.

Браузер не ходит в Overpass напрямую: публичные серверы часто отвечают 502/504 (особенно overpass-api.de).
Здесь зеркала опрашиваются со сдвигом по времени: первое сразу, остальные через STAGGER секунд каждое.
Побеждает первое успешное, остальные запросы отменяются. Если все зеркала ответили ошибкой, делается ещё один
круг. Один запрос зеркалу ограничен MIRROR_TIMEOUT секундами, поэтому ожидание всегда конечно.

Запрос лёгкий и строгий: прямоугольник (bbox) вместо круга; внутри него только amenity=townhall/register_office
и объекты, у которых название похоже на название госучреждения (жёсткие фразы, не одиночные корни). Теги office=*
не используются: их часто ставят общественным организациям. Лимит ответа — MAX_ELEMENTS.
Результат кэшируется на сутки по сетке координат (~2 км), а если зеркала недоступны, отдаётся прошлый
удачный ответ (до 14 дней) с признаком stale.

Список зеркал можно переопределить переменной окружения OVERPASS_URLS (адреса через запятую).
Кэш живёт в памяти процесса и сбрасывается при перезапуске API.
"""
from __future__ import annotations

import asyncio
import logging
import math
import os
import time
from typing import Any
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, HTTPException, Query

logger = logging.getLogger(__name__)

nearby_router = APIRouter(prefix="/api")

# Порядок важен: чем раньше зеркало, тем раньше оно получает запрос.
DEFAULT_MIRRORS = (
    "https://ovp.dresel.systems/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
)

# Названия госучреждений. Регистр учитываем вручную ([Пп]), чтобы не включать дорогой флаг регистронезависимого поиска.
# Одиночные корни вроде «военн», «труд», «социальн» намеренно не используем: они тянут лишнее.
OSM_NAME = (
    "ЖЭС|ЖРЭО|ЖРЭУ|ЗАГС|[Жж]илищн|[Жж]ыллёв|[Пп]аспортн|[Пп]ашпартн|"
    "[Вв]оенкомат|[Вв]аенкамат|[Вв]оенн.*[Кк]омиссариат|[Вв]аенн.*[Кк]амісарыят|"
    "[Ии]сполком|[Вв]ыканкам|[Ии]сполнительн.*[Кк]омитет|[Вв]ыканаўч.*[Кк]амітэт|"
    "[Аа]дминистрация .*[Рр]айона|[Аа]дміністрацыя .*[Рр]аёна|"
    "[Нн]алогов.*[Ии]нспекц|[Пп]адатков.*[Іі]нспекц|[Ии]нспекци.*МНС|[Іі]нспекцыя.*МНС|"
    "[Сс]оциальн.*[Зз]ащит|[Сс]ацыяльн.*[Аа]барон|[Зз]анятост|[Зз]анятасц|ФСЗН"
)

USER_AGENT = "DaRechy/0.2 (portal of public services of Belarus; educational project)"
FRESH_SECONDS = 24 * 3600
STALE_SECONDS = 14 * 24 * 3600
GRID = 0.02  # шаг сетки кэша в градусах, ~2 км
MAX_SEARCH_RADIUS = 8000  # м, больше зеркала обрабатывают слишком долго
EXTRA_RADIUS = 1500  # запас, чтобы округление точки не теряло объекты
MAX_ELEMENTS = 500  # лимит объектов в ответе Overpass (при переборе зеркало обрезает не по расстоянию)
MAX_CACHE = 300
MIRROR_TIMEOUT = 16.0  # секунд на один запрос к зеркалу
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


def mirrors() -> list[str]:
    raw = os.getenv("OVERPASS_URLS", "")
    urls = [item.strip() for item in raw.split(",") if item.strip()]
    return urls or list(DEFAULT_MIRRORS)


def build_query(lat: float, lon: float, radius: int) -> str:
    """Лёгкий запрос: bbox вокруг точки, муниципальные теги и названия госучреждений."""
    d_lat = radius / 111_320
    d_lon = radius / (111_320 * max(math.cos(math.radians(lat)), 0.2))
    bbox = f"{lat - d_lat:.5f},{lon - d_lon:.5f},{lat + d_lat:.5f},{lon + d_lon:.5f}"
    return (
        f"[out:json][timeout:15][bbox:{bbox}];("
        'nwr["amenity"~"^(townhall|register_office)$"];'
        f'nwr["name"~"{OSM_NAME}"];'
        f");out tags center {MAX_ELEMENTS};"
    )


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
            elements, source = await query_mirrors(
                build_query(clat, clon, search_radius + EXTRA_RADIUS), mirrors()
            )
        except RuntimeError as exc:
            if hit and _now() - hit[0] < STALE_SECONDS:
                logger.warning("Overpass недоступен (%s), отдаём устаревший кэш", exc)
                return {"elements": hit[1], "source": hit[2], "cached": True, "stale": True}
            raise HTTPException(502, f"Серверы OpenStreetMap недоступны: {exc}") from exc
        _remember(key, elements, source)
        logger.info("Overpass: %s, объектов %d, точка %s,%s", source, len(elements), clat, clon)
        return {"elements": elements, "source": source, "cached": False, "stale": False}
