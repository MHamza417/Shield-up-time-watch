import socket
from datetime import datetime, timezone
from uuid import UUID, uuid4

import jwt
import pytest
from fastapi.testclient import TestClient

from app import main
from app import tasks
from app.settings import settings
from app.targets import validate_public_target


class FakeConnection:
    def __init__(self):
        self.executed = []

    async def execute(self, query, *args):
        self.executed.append((query, args))

    async def fetch(self, _query, *_args):
        return []

    async def fetchrow(self, query, *args):
        if "SELECT id FROM audit_sites" in query:
            return {"id": args[0]}
        if "FROM audit_requests" in query:
            return {
                "id": UUID(str(args[0])),
                "site_id": 12,
                "status": "completed",
                "detail": None,
                "results": '{"ssl":{"valid":true}}',
                "created_at": datetime.now(timezone.utc),
                "overall_score": 82,
                "performance_score": 90,
                "security_score": 77,
                "ssl_score": 100,
                "security_headers_score": 54,
                "grade": "B",
            }
        if "INSERT INTO audit_sites" in query:
            return {
                "id": 12,
                "name": args[0],
                "url": args[1],
                "created_by": args[2],
                "created_at": datetime.now(timezone.utc),
            }
        return None

    async def close(self):
        return None


@pytest.fixture
def api(monkeypatch):
    connection = FakeConnection()

    async def fake_database():
        yield connection

    main.app.dependency_overrides[main.get_database] = fake_database
    monkeypatch.setattr(main.asyncpg, "connect", lambda *_args, **_kwargs: connection)
    yield TestClient(main.app), connection
    main.app.dependency_overrides.clear()


def admin_headers():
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


def public_dns(_hostname, _port, **_kwargs):
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("8.8.8.8", 443))]


def test_private_and_reserved_targets_are_rejected(monkeypatch):
    monkeypatch.setattr(
        "app.targets.socket.getaddrinfo",
        lambda *_args, **_kwargs: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("8.8.8.8", 443)),
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.0.0.2", 443)),
        ],
    )

    with pytest.raises(ValueError, match="Private"):
        validate_public_target("https://client.example")


def test_public_target_is_normalized(monkeypatch):
    monkeypatch.setattr("app.targets.socket.getaddrinfo", public_dns)

    assert validate_public_target("HTTPS://Client.Example") == "https://client.example/"


def test_site_creation_saves_confirmed_public_site(api, monkeypatch):
    client, _connection = api
    monkeypatch.setattr("app.targets.socket.getaddrinfo", public_dns)

    response = client.post(
        "/api/sites",
        json={
            "name": "Client",
            "url": "https://client.example",
            "authorization_confirmed": True,
        },
        headers=admin_headers(),
    )

    assert response.status_code == 201
    assert response.json()["name"] == "Client"
    assert response.json()["url"] == "https://client.example/"


def test_site_creation_requires_auth_and_authorization(api):
    client, _connection = api
    body = {"name": "Client", "url": "https://client.example"}

    assert client.post("/api/sites", json=body).status_code == 401
    response = client.post("/api/sites", json=body, headers=admin_headers())

    assert response.status_code == 400
    assert "authorized" in response.json()["detail"]


@pytest.mark.parametrize("origin", ["http://localhost:5173", "http://localhost:5174"])
def test_audit_api_allows_local_frontend_preflight(api, origin):
    client, _connection = api
    response = client.options(
        "/api/sites",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization,content-type",
        },
    )

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == origin


def test_audit_api_allows_branding_update_preflight(api):
    client, _connection = api
    response = client.options(
        "/api/settings/branding",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "PUT",
            "Access-Control-Request-Headers": "authorization,content-type",
        },
    )

    assert response.status_code == 200
    assert "PUT" in response.headers["access-control-allow-methods"]


def test_site_creation_blocks_loopback_targets(api):
    client, _connection = api
    response = client.post(
        "/api/sites",
        json={
            "name": "Local",
            "url": "http://127.0.0.1",
            "authorization_confirmed": True,
        },
        headers=admin_headers(),
    )

    assert response.status_code == 422
    assert "Private" in response.json()["detail"]


def test_on_demand_request_is_queued_and_exposed_as_waiting_for_engine(api, monkeypatch):
    client, connection = api
    queued = {}

    def fake_send_task(name, *, args, task_id):
        queued.update({"name": name, "args": args, "task_id": task_id})

    monkeypatch.setattr(main.celery_app, "send_task", fake_send_task)
    response = client.post("/api/sites/12/audits", headers=admin_headers())

    assert response.status_code == 202
    assert response.json()["status"] == "queued"
    assert "request ID" in response.json()["detail"]
    assert queued["name"] == "app.tasks.run_audit_request"
    assert queued["args"] == [queued["task_id"]]
    assert any("INSERT INTO audit_requests" in query for query, _args in connection.executed)


def test_audit_status_returns_saved_json_results(api):
    client, _connection = api
    request_id = uuid4()

    response = client.get(
        f"/api/audits/{request_id}",
        headers=admin_headers(),
    )

    assert response.status_code == 200
    assert response.json()["results"] == {"ssl": {"valid": True}}
    assert response.json()["overall_score"] == 82
    assert response.json()["grade"] == "B"


def test_worker_persists_audit_result(monkeypatch):
    executed = []

    class FakeConnection:
        async def fetchrow(self, _query, _request_id):
            return {
                "url": "https://client.example/",
                "authorization_confirmed": True,
                "status": "queued",
            }

        async def execute(self, query, *args):
            executed.append((query, args))
            return "UPDATE 1"

        async def close(self):
            return None

    async def fake_connect(*_args, **_kwargs):
        return FakeConnection()

    monkeypatch.setattr(tasks.asyncpg, "connect", fake_connect)
    monkeypatch.setattr(
        tasks,
        "audit_website",
        lambda url: {"url": url, "http": {"status_code": 200}},
    )

    async def fake_lighthouse(_url):
        return {"score": 92, "metrics": {}, "opportunities": []}

    monkeypatch.setattr(tasks, "run_lighthouse", fake_lighthouse)

    request_id = uuid4()
    result = tasks.run_audit_request.run(str(request_id))

    assert result == {"status": "completed", "request_id": str(request_id)}
    assert len(executed) == 2
    assert "status = 'running'" in executed[0][0]
    assert "status = 'completed'" in executed[1][0]
    assert '"status_code": 200' in executed[1][1][1]
    assert "overall_score = $3" in executed[1][0]
    assert executed[1][1][2:] == (None, 92, None, None, None, None)
