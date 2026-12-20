from datetime import datetime, timezone
from uuid import uuid4

import bcrypt
import jwt
from fastapi.testclient import TestClient

from app import main
from app.settings import settings

CLIENT_A_ID = 11
CLIENT_B_ID = 22
SITE_A_ID = 101
SITE_B_ID = 202
AUDIT_A_ID = uuid4()
AUDIT_B_ID = uuid4()
SITE_OWNERS = {SITE_A_ID: CLIENT_A_ID, SITE_B_ID: CLIENT_B_ID}
AUDIT_SITES = {AUDIT_A_ID: SITE_A_ID, AUDIT_B_ID: SITE_B_ID}


def _headers(user_id: int, role: str = "client"):
    token = jwt.encode(
        {
            "sub": str(user_id),
            "email": f"client-{user_id}@example.test",
            "role": role,
            "iss": "shield-uptimewatch",
        },
        settings.jwt_secret,
        algorithm="HS256",
    )
    return {"Authorization": f"Bearer {token}"}


class ClientCreationConnection:
    def __init__(self):
        self.executed = []
        self.password_hash = None

    def transaction(self):
        class Transaction:
            async def __aenter__(self):
                return self

            async def __aexit__(self, *_args):
                return False

        return Transaction()

    async def execute(self, query, *args):
        self.executed.append((query, args))
        return "OK"

    async def fetchrow(self, query, *args):
        if "INSERT INTO users" in query:
            self.password_hash = args[1]
            return {
                "id": 31,
                "email": args[0],
                "created_at": datetime.now(timezone.utc),
            }
        return None

    async def close(self):
        return None


class SiteAssignmentConnection:
    def __init__(self):
        self.inserted = None

    async def execute(self, *_args):
        return "OK"

    async def fetchrow(self, query, *args):
        if "SELECT user_id FROM audit_clients" in query:
            return {"user_id": args[0]}
        if "INSERT INTO audit_sites" in query:
            self.inserted = args
            return {
                "id": SITE_A_ID,
                "name": args[0],
                "url": args[1],
                "created_by": args[2],
                "client_id": args[3],
                "created_at": datetime.now(timezone.utc),
            }
        return None

    async def close(self):
        return None


class ClientIsolationConnection:
    async def execute(self, *_args):
        return "OK"

    async def fetchrow(self, query, *args):
        role, user_id = args[1:3] if len(args) >= 3 else ("agency_user", 1)
        if "SELECT id FROM audit_sites" in query:
            site_id = args[0]
            owner = SITE_OWNERS.get(site_id)
            if owner is not None and (role != "client" or owner == user_id):
                return {"id": site_id}
            return None

        if "FROM audit_requests AS r" in query:
            audit_id = args[0]
            site_id = AUDIT_SITES.get(audit_id)
            owner = SITE_OWNERS.get(site_id)
            if owner is None or (role == "client" and owner != user_id):
                return None
            if "SELECT r.status" in query:
                return {"status": "completed"}
            return {
                "id": audit_id,
                "site_id": site_id,
                "status": "completed",
                "detail": None,
                "results": {"ssl": {"valid": True}},
                "created_at": datetime.now(timezone.utc),
                "overall_score": 82,
                "performance_score": 90,
                "security_score": 77,
                "ssl_score": 100,
                "security_headers_score": 54,
                "grade": "B",
            }

        if "FROM audit_pdf_reports AS p" in query:
            audit_id = args[0]
            site_id = AUDIT_SITES.get(audit_id)
            owner = SITE_OWNERS.get(site_id)
            if owner is None or (role == "client" and owner != user_id):
                return None
            if "pdf_data" in query:
                return {
                    "status": "completed",
                    "pdf_data": b"%PDF-1.4 client report",
                    "name": "Client website",
                }
            return {"status": "completed", "detail": None}
        return None

    async def fetch(self, query, *args):
        if "FROM audit_sites" in query:
            role, user_id = args
            return [
                {
                    "id": site_id,
                    "name": f"Site {site_id}",
                    "url": f"https://site-{site_id}.example/",
                    "created_by": 1,
                    "client_id": owner,
                    "created_at": datetime.now(timezone.utc),
                }
                for site_id, owner in SITE_OWNERS.items()
                if role != "client" or owner == user_id
            ]
        if "FROM audit_requests AS r" in query:
            site_id = args[0]
            audit_id = AUDIT_A_ID if site_id == SITE_A_ID else AUDIT_B_ID
            return [{
                "id": audit_id,
                "site_id": site_id,
                "status": "completed",
                "detail": None,
                "created_at": datetime.now(timezone.utc),
                "overall_score": 82,
                "performance_score": 90,
                "security_score": 77,
                "ssl_score": 100,
                "security_headers_score": 54,
                "grade": "B",
                "pdf_status": "completed",
            }]
        return []

    async def close(self):
        return None


def _client(monkeypatch, connection):
    async def fake_database():
        yield connection

    main.app.dependency_overrides[main.get_database] = fake_database
    return TestClient(main.app)


def test_agency_can_create_client_login(monkeypatch):
    connection = ClientCreationConnection()
    client = _client(monkeypatch, connection)

    response = client.post(
        "/api/clients",
        json={
            "name": "Client A",
            "email": "CLIENT-A@example.test",
            "password": "Strong-client-password-1",
        },
        headers=_headers(1, "agency_user"),
    )

    main.app.dependency_overrides.clear()
    assert response.status_code == 201
    assert response.json()["email"] == "client-a@example.test"
    assert bcrypt.checkpw(
        b"Strong-client-password-1",
        connection.password_hash.encode("ascii"),
    )
    assert any("INSERT INTO audit_clients" in query for query, _args in connection.executed)


def test_agency_can_assign_authorized_site_to_client(monkeypatch):
    connection = SiteAssignmentConnection()
    client = _client(monkeypatch, connection)
    monkeypatch.setattr(
        "app.targets.socket.getaddrinfo",
        lambda *_args, **_kwargs: [
            (2, 1, 6, "", ("8.8.8.8", 443)),
        ],
    )

    response = client.post(
        "/api/sites",
        json={
            "name": "Client A website",
            "url": "https://client-a.example/",
            "authorization_confirmed": True,
            "client_id": CLIENT_A_ID,
        },
        headers=_headers(1, "agency_user"),
    )
    main.app.dependency_overrides.clear()

    assert response.status_code == 201
    assert response.json()["client_id"] == CLIENT_A_ID
    assert connection.inserted[3] == CLIENT_A_ID


def test_client_a_only_lists_its_own_sites_and_reports(monkeypatch):
    connection = ClientIsolationConnection()
    client = _client(monkeypatch, connection)
    headers = _headers(CLIENT_A_ID)

    sites = client.get("/api/sites", headers=headers)
    audits = client.get(f"/api/sites/{SITE_A_ID}/audits", headers=headers)
    pdf = client.get(f"/api/audits/{AUDIT_A_ID}/pdf/download", headers=headers)
    main.app.dependency_overrides.clear()

    assert sites.status_code == 200
    assert [site["id"] for site in sites.json()] == [SITE_A_ID]
    assert audits.status_code == 200
    assert [audit["id"] for audit in audits.json()] == [str(AUDIT_A_ID)]
    assert pdf.status_code == 200
    assert pdf.content.startswith(b"%PDF-")


def test_client_a_cannot_access_client_b_sites_audits_or_pdfs(monkeypatch):
    connection = ClientIsolationConnection()
    client = _client(monkeypatch, connection)
    headers = _headers(CLIENT_A_ID)
    denied_responses = [
        client.get(f"/api/sites/{SITE_B_ID}/trends", headers=headers),
        client.get(f"/api/sites/{SITE_B_ID}/audits", headers=headers),
        client.get(f"/api/audits/{AUDIT_B_ID}", headers=headers),
        client.post(f"/api/audits/{AUDIT_B_ID}/pdf", headers=headers),
        client.get(f"/api/audits/{AUDIT_B_ID}/pdf", headers=headers),
        client.get(f"/api/audits/{AUDIT_B_ID}/pdf/download", headers=headers),
    ]
    main.app.dependency_overrides.clear()

    assert [response.status_code for response in denied_responses] == [404] * 6


def test_client_role_cannot_create_accounts_or_sites(monkeypatch):
    connection = ClientIsolationConnection()
    client = _client(monkeypatch, connection)
    headers = _headers(CLIENT_A_ID)

    create_client = client.post(
        "/api/clients",
        json={
            "name": "Another",
            "email": "another@example.test",
            "password": "Strong-client-password-1",
        },
        headers=headers,
    )
    create_site = client.post(
        "/api/sites",
        json={
            "name": "Unauthorized",
            "url": "https://public.example/",
            "authorization_confirmed": True,
        },
        headers=headers,
    )
    main.app.dependency_overrides.clear()

    assert create_client.status_code == 403
    assert create_site.status_code == 403
