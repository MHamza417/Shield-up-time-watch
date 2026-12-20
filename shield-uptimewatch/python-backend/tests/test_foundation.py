from fastapi.testclient import TestClient

from app import main
from app.celery_app import celery_app


def test_health_reports_available_dependencies(monkeypatch):
    class FakeConnection:
        async def fetchval(self, _query):
            return None

        async def close(self):
            return None

    async def fake_connect(*_args, **_kwargs):
        return FakeConnection()

    monkeypatch.setattr(main.asyncpg, "connect", fake_connect)
    response = TestClient(main.app).get("/health")

    assert response.status_code == 200
    assert response.json() == {"database": True, "ok": True}


def test_health_returns_unavailable_when_a_dependency_is_down(monkeypatch):
    async def fail_connect(*_args, **_kwargs):
        raise OSError("database unavailable")

    monkeypatch.setattr(main.asyncpg, "connect", fail_connect)
    response = TestClient(main.app).get("/health")

    assert response.status_code == 503
    assert response.json() == {"database": False, "ok": False}


def test_celery_app_is_configured():
    assert celery_app.main == "shield_audit_report"
    assert celery_app.conf.task_serializer == "json"
