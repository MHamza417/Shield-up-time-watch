import base64
from datetime import datetime, timezone
from uuid import uuid4

import jwt
import pytest
from fastapi.testclient import TestClient

from app import main
from app import tasks
from app.pdf_reports import build_audit_pdf
from app.settings import settings

TINY_PNG = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC"
)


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


def _payload():
    return {
        "branding": {
            "company_name": "Audit Agency",
            "primary_color": "#0F766E",
            "logo_data": base64.b64decode(TINY_PNG),
        },
        "client_name": "Client A",
        "site_name": "Client A website",
        "url": "https://client.example/",
        "audited_at": "2026-08-01T04:00:00+00:00",
        "overall_score": 82,
        "performance_score": 90,
        "security_score": 77,
        "ssl_score": 100,
        "security_headers_score": 54,
        "grade": "B",
        "results": {
            "ssl": {"checked": True, "valid": True, "days_remaining": 90},
            "security_headers": {
                "content-security-policy": {"pass": True},
                "referrer-policy": {"pass": False},
            },
            "lighthouse": {
                "score": 90,
                "metrics": {
                    "largest-contentful-paint": {
                        "title": "Largest Contentful Paint",
                        "display_value": "2.1 s",
                    }
                },
                "opportunities": [
                    {"title": "Reduce unused JavaScript", "display_value": "1.2 s"}
                ],
            },
        },
        "trend_summary": {
            "previous_month": "2026-07",
            "overall_change": 4,
            "performance_change": -2,
            "security_change": 8,
        },
    }


class PdfApiConnection:
    def __init__(self):
        self.executed = []
        self.pdf_status = None
        self.audit_status = "completed"

    async def execute(self, query, *args):
        self.executed.append((query, args))
        if "INSERT INTO audit_pdf_reports" in query:
            self.pdf_status = "queued"
        return "OK"

    async def fetchrow(self, query, *args):
        if "INSERT INTO audit_branding" in query:
            return {
                "company_name": args[0],
                "primary_color": args[1],
                "logo_mime": args[2],
                "logo_data": args[3],
                "updated_at": datetime.now(timezone.utc),
            }
        if "FROM audit_branding" in query:
            return {
                "company_name": "Audit Agency",
                "primary_color": "#0F766E",
                "logo_mime": "image/png",
                "logo_data": b"\x89PNG\r\n\x1a\nlogo",
                "updated_at": datetime.now(timezone.utc),
            }
        if "SELECT r.status" in query:
            return {"status": self.audit_status}
        if "SELECT p.status" in query and "pdf_data" not in query:
            return {"status": self.pdf_status, "detail": None} if self.pdf_status else None
        if "SELECT p.status" in query and "pdf_data" in query:
            return {
                "status": "completed",
                "pdf_data": b"%PDF-1.4 test",
                "name": "Client A",
            }
        if "SELECT status FROM audit_pdf_reports" in query:
            return {"status": self.pdf_status} if self.pdf_status else None
        return None

    async def close(self):
        return None


@pytest.fixture
def pdf_api(monkeypatch):
    connection = PdfApiConnection()

    async def fake_database():
        yield connection

    main.app.dependency_overrides[main.get_database] = fake_database
    yield TestClient(main.app), connection
    main.app.dependency_overrides.clear()


def test_reportlab_builds_branded_pdf_with_audit_sections():
    pdf = build_audit_pdf(_payload())

    assert pdf.startswith(b"%PDF-")
    assert b"%%EOF" in pdf[-100:]


def test_branding_api_stores_logo_and_returns_brand_settings(pdf_api):
    client, connection = pdf_api
    logo = TINY_PNG

    response = client.put(
        "/api/settings/branding",
        json={
            "company_name": "Audit Agency",
            "primary_color": "#0f766e",
            "logo_base64": logo,
        },
        headers=_headers(),
    )

    assert response.status_code == 200
    assert response.json()["primary_color"] == "#0F766E"
    assert response.json()["logo_base64"] == logo
    assert any("INSERT INTO audit_branding" in query for query, _args in connection.executed)


def test_branding_api_rejects_non_image_logo(pdf_api):
    client, _connection = pdf_api

    response = client.put(
        "/api/settings/branding",
        json={
            "company_name": "Audit Agency",
            "primary_color": "#0F766E",
            "logo_base64": base64.b64encode(b"not an image").decode("ascii"),
        },
        headers=_headers(),
    )

    assert response.status_code == 422


def test_pdf_request_queues_celery_generation(pdf_api, monkeypatch):
    client, connection = pdf_api
    queued = []
    request_id = uuid4()
    monkeypatch.setattr(
        main.celery_app,
        "send_task",
        lambda name, *, args: queued.append((name, args)),
    )

    response = client.post(
        f"/api/audits/{request_id}/pdf",
        headers=_headers(),
    )

    assert response.status_code == 202
    assert response.json()["status"] == "queued"
    assert queued == [("app.tasks.generate_audit_pdf", [str(request_id)])]
    assert any("INSERT INTO audit_pdf_reports" in query for query, _args in connection.executed)


def test_pdf_request_rejects_incomplete_audits(pdf_api, monkeypatch):
    client, connection = pdf_api
    queued = []
    monkeypatch.setattr(main.celery_app, "send_task", lambda *args, **kwargs: queued.append(True))
    connection.audit_status = "running"
    request_id = uuid4()

    response = client.post(
        f"/api/audits/{request_id}/pdf",
        headers=_headers(),
    )

    assert response.status_code == 409
    assert queued == []


def test_pdf_status_and_download_return_saved_file(pdf_api):
    client, connection = pdf_api
    connection.pdf_status = "completed"
    request_id = uuid4()

    status_response = client.get(
        f"/api/audits/{request_id}/pdf",
        headers=_headers(),
    )
    download_response = client.get(
        f"/api/audits/{request_id}/pdf/download",
        headers=_headers(),
    )

    assert status_response.status_code == 200
    assert status_response.json()["download_url"].endswith("/pdf/download")
    assert download_response.status_code == 200
    assert download_response.headers["content-type"] == "application/pdf"
    assert download_response.content.startswith(b"%PDF-")


def test_pdf_celery_task_renders_and_persists_report(monkeypatch):
    request_id = uuid4()
    executed = []
    rendered = []
    record = {
        "id": request_id,
        "site_id": 12,
        "status": "completed",
        "results": _payload()["results"],
        "overall_score": 82,
        "performance_score": 90,
        "security_score": 77,
        "ssl_score": 100,
        "security_headers_score": 54,
        "grade": "B",
        "created_at": datetime(2026, 8, 1, tzinfo=timezone.utc),
        "site_name": "Client A website",
        "client_name": "Client A website",
        "url": "https://client.example/",
        "company_name": "Audit Agency",
        "primary_color": "#0F766E",
        "logo_data": None,
    }

    class PdfTaskConnection:
        async def fetchrow(self, query, *_args):
            if "FROM audit_requests AS r" in query:
                return record
            if "SELECT status FROM audit_pdf_reports" in query:
                return {"status": "queued"}
            return None

        async def execute(self, query, *args):
            executed.append((query, args))
            return "UPDATE 1"

        async def close(self):
            return None

    async def fake_connect(*_args, **_kwargs):
        return PdfTaskConnection()

    monkeypatch.setattr(tasks.asyncpg, "connect", fake_connect)

    def fake_build(payload):
        rendered.append(payload)
        return b"%PDF-1.4 generated"

    monkeypatch.setattr(tasks, "build_audit_pdf", fake_build)
    result = tasks.generate_audit_pdf.run(str(request_id))

    assert result == {"status": "completed", "request_id": str(request_id)}
    assert rendered[0]["branding"]["company_name"] == "Audit Agency"
    assert any("status = 'running'" in query for query, _args in executed)
    saved = next(args for query, args in executed if "pdf_data = $2" in query)
    assert saved[1] == b"%PDF-1.4 generated"
