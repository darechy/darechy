"""Тесты «Госуслуги рядом»: 2ГИС, запасной Overpass, кэш, границы Беларуси. Сеть не используется."""
import asyncio

import httpx
import pytest
from fastapi import HTTPException

from app.api import nearby_routes

ELEMENTS = [{"type": "node", "id": 1, "lat": 53.9, "lon": 27.5, "tags": {"name": "ЖЭС №1"}}]
GIS_ELEMENTS = [
    {"type": "2gis", "id": "7", "lat": 53.9, "lon": 27.5, "tags": {"name": "Военный комиссариат", "dr_cat": "military"}}
]


@pytest.fixture(autouse=True)
def clean_cache(monkeypatch):
    monkeypatch.setattr(nearby_routes, "STAGGER", 0.0)
    monkeypatch.setattr(nearby_routes, "ROUND_PAUSE", 0.0)
    monkeypatch.setattr(nearby_routes, "twogis_key", lambda: "")
    nearby_routes._cache.clear()
    nearby_routes._locks.clear()
    yield
    nearby_routes._cache.clear()
    nearby_routes._locks.clear()


def call(lat=53.9, lon=27.56):
    return asyncio.run(nearby_routes.nearby(lat=lat, lon=lon, radius=10000))


def mock_client(monkeypatch, handler):
    real = httpx.AsyncClient

    def make(*args, **kwargs):
        return real(*args, transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(nearby_routes.httpx, "AsyncClient", make)


def test_second_call_comes_from_cache(monkeypatch):
    calls = []

    async def fake(query, urls):
        calls.append(urls)
        return ELEMENTS, "mirror.test"

    monkeypatch.setattr(nearby_routes, "query_mirrors", fake)
    first = call()
    second = call(lat=53.905, lon=27.565)  # та же ячейка сетки
    assert first["cached"] is False and second["cached"] is True
    assert second["elements"] == ELEMENTS
    assert len(calls) == 1


def test_stale_cache_is_used_when_all_sources_fail(monkeypatch):
    async def ok(query, urls):
        return ELEMENTS, "mirror.test"

    async def broken(query, urls):
        raise RuntimeError("all down")

    monkeypatch.setattr(nearby_routes, "query_mirrors", ok)
    call()
    key = next(iter(nearby_routes._cache))
    stored = nearby_routes._cache[key]
    nearby_routes._cache[key] = (stored[0] - nearby_routes.FRESH_SECONDS - 10, stored[1], stored[2])
    monkeypatch.setattr(nearby_routes, "query_mirrors", broken)
    result = call()
    assert result["stale"] is True and result["elements"] == ELEMENTS


def test_502_when_no_cache_and_sources_fail(monkeypatch):
    async def broken(query, urls):
        raise RuntimeError("all down")

    monkeypatch.setattr(nearby_routes, "query_mirrors", broken)
    with pytest.raises(HTTPException) as info:
        call()
    assert info.value.status_code == 502


def test_outside_belarus_is_rejected():
    with pytest.raises(HTTPException) as info:
        call(lat=48.85, lon=2.35)
    assert info.value.status_code == 422


def test_2gis_is_used_when_key_is_set(monkeypatch):
    async def gis(key, lat, lon, radius):
        assert key == "secret"
        return GIS_ELEMENTS

    async def mirrors_must_not_be_called(query, urls):
        raise AssertionError("Overpass не должен вызываться")

    monkeypatch.setattr(nearby_routes, "twogis_key", lambda: "secret")
    monkeypatch.setattr(nearby_routes, "query_2gis", gis)
    monkeypatch.setattr(nearby_routes, "query_mirrors", mirrors_must_not_be_called)
    result = call()
    assert result["source"] == "2gis" and result["elements"] == GIS_ELEMENTS


@pytest.mark.parametrize("failure", ["error", "empty"])
def test_overpass_is_fallback_when_2gis_fails_or_is_empty(monkeypatch, failure):
    async def gis(key, lat, lon, radius):
        if failure == "error":
            raise RuntimeError("2gis down")
        return []

    async def mirrors(query, urls):
        return ELEMENTS, "mirror.test"

    monkeypatch.setattr(nearby_routes, "twogis_key", lambda: "secret")
    monkeypatch.setattr(nearby_routes, "query_2gis", gis)
    monkeypatch.setattr(nearby_routes, "query_mirrors", mirrors)
    result = call()
    assert result["source"] == "mirror.test" and result["elements"] == ELEMENTS


def test_2gis_keeps_only_matching_active_government_names(monkeypatch):
    week = {day: {"working_hours": [{"from": "09:00", "to": "18:00"}]} for day in ("Mon", "Tue")}

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.host == "catalog.api.2gis.com"
        if request.url.params["q"] != "военный комиссариат":
            return httpx.Response(200, json={"meta": {"code": 404}})
        items = [
            {
                "id": "1",
                "name": "Военный комиссариат Ленинского района",
                "address_name": "улица Тестовая, 1",
                "point": {"lat": 53.9, "lon": 27.5},
                "schedule": week,
            },
            {"id": "2", "name": "Трест топлива", "point": {"lat": 53.9, "lon": 27.5}},
            {"id": "3", "name": "Военный комиссариат без координат"},
        ]
        return httpx.Response(200, json={"meta": {"code": 200}, "result": {"items": items}})

    mock_client(monkeypatch, handler)
    elements = asyncio.run(nearby_routes.query_2gis("secret", 53.9, 27.56, 9500))
    assert len(elements) == 1
    tags = elements[0]["tags"]
    assert tags["dr_cat"] == "military" and tags["opening_hours"] == "Пн–Вт 09:00–18:00"
    assert tags["addr:street"] == "улица Тестовая, 1"


def test_2gis_all_requests_failing_raises(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"meta": {"code": 403, "error": {"message": "Invalid key"}}})

    mock_client(monkeypatch, handler)
    with pytest.raises(RuntimeError) as info:
        asyncio.run(nearby_routes.query_2gis("bad", 53.9, 27.56, 9500))
    assert "403" in str(info.value)


def test_schedule_24x7_and_empty():
    assert nearby_routes._schedule_text({"is_24x7": True}) == "круглосуточно"
    assert nearby_routes._schedule_text(None) == ""


def test_working_mirror_wins_over_broken_ones(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "good.test":
            return httpx.Response(200, json={"elements": ELEMENTS})
        return httpx.Response(502)

    mock_client(monkeypatch, handler)
    elements, source = asyncio.run(
        nearby_routes.query_mirrors(
            "q", ["https://bad.test/api", "https://worse.test/api", "https://good.test/api"]
        )
    )
    assert source == "good.test" and elements == ELEMENTS


def test_second_round_recovers_after_first_fails(monkeypatch):
    attempts = []

    def handler(request: httpx.Request) -> httpx.Response:
        attempts.append(request.url.host)
        if len(attempts) == 1:
            return httpx.Response(502)
        return httpx.Response(200, json={"elements": ELEMENTS})

    mock_client(monkeypatch, handler)
    elements, source = asyncio.run(nearby_routes.query_mirrors("q", ["https://one.test/api"]))
    assert source == "one.test" and elements == ELEMENTS
    assert len(attempts) == 2


def test_all_mirrors_down_raises(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(502)

    mock_client(monkeypatch, handler)
    with pytest.raises(RuntimeError) as info:
        asyncio.run(nearby_routes.query_mirrors("q", ["https://a.test/api", "https://b.test/api"]))
    assert "a.test" in str(info.value) and "b.test" in str(info.value)
