from datetime import datetime, timezone

import jwt
import pytest
from fastapi.testclient import TestClient

from app import main
from app.settings import settings


class TrendConnection:
    def __init__(self, *, site_exists=True):
        self.site_exists = site_exists
        self.trend_query = None
        self.trend_args = None

    async def execute(self, *_args):
        return "OK"

    async def fetchrow(self, query, *_args):
        if "SELECT id FROM audit_sites" in query:
            return {"id": 8} if self.site_exists else None
        return None

    async def fetch(self, query, *args):
        self.trend_query = query
        self.trend_args = args
        return [
            {
                "month": "2026-07",
                "overall_score": 82,
                "performance_score": 90,
                "security_score": 77,
                "grade": "B",
                "audited_at": datetime(2026, 7, 1, tzinfo=timezone.utc),
            },
            {
                "month": "2026-08",
                "overall_score": None,
                "performance_score": None,
                "security_score": None,
                "grade": None,
                "audited_at": None,
            },
        ]

    async def close(self):
        return None


def _headers():
    token = jwt.encode(
        {
            "sub": "1",
            "email": "admin@example.test",
            "role": "admin",
            "iss": "shield-uptimewatch",
        },
        settings.jwt_secret,
        algorithm="HS256",
    )
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def trend_api(monkeypatch):
    connection = TrendConnection()

    async def fake_database():
        yield connection

    main.app.dependency_overrides[main.get_database] = fake_database
    yield TestClient(main.app), connection
    main.app.dependency_overrides.clear()


def test_trend_endpoint_returns_monthly_scores_and_empty_months(trend_api):
    client, connection = trend_api

    response = client.get(
        "/api/sites/8/trends?months=6",
        headers=_headers(),
    )

    assert response.status_code == 200
    assert response.json()[0]["overall_score"] == 82
    assert response.json()[0]["audited_at"].startswith("2026-07-01")
    assert response.json()[1]["overall_score"] is None
    assert connection.trend_args == (8, 6)
    assert "generate_series" in connection.trend_query
    assert "ORDER BY created_at DESC" in connection.trend_query


@pytest.mark.parametrize("months", [5, 13])
def test_trend_endpoint_restricts_history_window(trend_api, months):
    client, _connection = trend_api

    response = client.get(
        f"/api/sites/8/trends?months={months}",
        headers=_headers(),
    )

    assert response.status_code == 422


def test_trend_endpoint_hides_unknown_sites(monkeypatch):
    connection = TrendConnection(site_exists=False)

    async def fake_database():
        yield connection

    main.app.dependency_overrides[main.get_database] = fake_database
    try:
        response = TestClient(main.app).get(
            "/api/sites/999/trends",
            headers=_headers(),
        )
    finally:
        main.app.dependency_overrides.clear()

    assert response.status_code == 404
    assert connection.trend_query is None
