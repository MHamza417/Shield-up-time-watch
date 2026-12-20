import base64
import binascii
import json
import logging
import re
from collections.abc import AsyncIterator
from io import BytesIO
from typing import Annotated, Any, TypeAlias
from uuid import UUID, uuid4

import asyncpg
import bcrypt
from fastapi import Depends, FastAPI, HTTPException, Query, Response, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from reportlab.lib.utils import ImageReader

from app.auth import require_admin, require_user
from app.celery_app import celery_app
from app.settings import settings
from app.targets import validate_public_target

logger = logging.getLogger(__name__)
app = FastAPI(title="Shield AuditReport API", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        origin.strip()
        for origin in settings.frontend_origins.split(",")
        if origin.strip()
    ],
    allow_methods=["GET", "POST", "PUT"],
    allow_headers=["Authorization", "Content-Type"],
)

AdminClaims: TypeAlias = Annotated[dict[str, Any], Depends(require_admin)]
UserClaims: TypeAlias = Annotated[dict[str, Any], Depends(require_user)]


class SiteCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    url: str = Field(min_length=1, max_length=2048)
    authorization_confirmed: bool = False
    client_id: int | None = Field(default=None, gt=0)


class ClientCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    email: str = Field(
        min_length=3,
        max_length=254,
        pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$",
    )
    password: str = Field(min_length=12, max_length=128)


class BrandingUpdate(BaseModel):
    company_name: str = Field(min_length=1, max_length=120)
    primary_color: str = Field(pattern=r"^#[0-9A-Fa-f]{6}$")
    logo_base64: str | None = Field(default=None, max_length=1_400_000)
    clear_logo: bool = False


async def get_database() -> AsyncIterator[asyncpg.Connection]:
    connection = await asyncpg.connect(settings.database_url, timeout=5)
    try:
        yield connection
    finally:
        await connection.close()


Database: TypeAlias = Annotated[asyncpg.Connection, Depends(get_database)]


async def ensure_audit_tables(connection: asyncpg.Connection) -> None:
    await connection.execute(
        """
        CREATE TABLE IF NOT EXISTS audit_sites (
            id BIGSERIAL PRIMARY KEY,
            name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
            url TEXT NOT NULL,
            created_by BIGINT NOT NULL,
            authorization_confirmed BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (url)
        );
        CREATE TABLE IF NOT EXISTS audit_clients (
            user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        ALTER TABLE audit_sites
            ADD COLUMN IF NOT EXISTS client_id INTEGER
                REFERENCES audit_clients(user_id) ON DELETE SET NULL;
        CREATE TABLE IF NOT EXISTS audit_requests (
            id UUID PRIMARY KEY,
            site_id BIGINT NOT NULL REFERENCES audit_sites(id) ON DELETE CASCADE,
            created_by BIGINT NOT NULL,
            status TEXT NOT NULL CHECK (
                status IN ('queued', 'awaiting_engine', 'running', 'completed', 'failed')
            ),
            detail TEXT,
            results JSONB,
            schedule_month DATE,
            overall_score SMALLINT,
            performance_score SMALLINT,
            security_score SMALLINT,
            ssl_score SMALLINT,
            security_headers_score SMALLINT,
            grade CHAR(1),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        ALTER TABLE audit_sites
            ADD COLUMN IF NOT EXISTS authorization_confirmed BOOLEAN NOT NULL DEFAULT TRUE;
        ALTER TABLE audit_requests
            ADD COLUMN IF NOT EXISTS results JSONB;
        ALTER TABLE audit_requests
            ADD COLUMN IF NOT EXISTS schedule_month DATE;
        ALTER TABLE audit_requests
            ADD COLUMN IF NOT EXISTS overall_score SMALLINT,
            ADD COLUMN IF NOT EXISTS performance_score SMALLINT,
            ADD COLUMN IF NOT EXISTS security_score SMALLINT,
            ADD COLUMN IF NOT EXISTS ssl_score SMALLINT,
            ADD COLUMN IF NOT EXISTS security_headers_score SMALLINT,
            ADD COLUMN IF NOT EXISTS grade CHAR(1);
        CREATE UNIQUE INDEX IF NOT EXISTS audit_requests_site_schedule_month_idx
            ON audit_requests (site_id, schedule_month)
            WHERE schedule_month IS NOT NULL;
        CREATE INDEX IF NOT EXISTS audit_requests_site_completed_time_idx
            ON audit_requests (site_id, created_at DESC)
            WHERE status = 'completed';
        CREATE INDEX IF NOT EXISTS audit_sites_client_idx
            ON audit_sites (client_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS audit_branding (
            id SMALLINT PRIMARY KEY CHECK (id = 1),
            company_name TEXT NOT NULL,
            primary_color TEXT NOT NULL
                CHECK (primary_color ~ '^#[0-9A-Fa-f]{6}$'),
            logo_mime TEXT,
            logo_data BYTEA,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        INSERT INTO audit_branding (id, company_name, primary_color)
        VALUES (1, 'Shield AuditReport', '#0F766E')
        ON CONFLICT (id) DO NOTHING;
        CREATE TABLE IF NOT EXISTS audit_pdf_reports (
            audit_request_id UUID PRIMARY KEY
                REFERENCES audit_requests(id) ON DELETE CASCADE,
            status TEXT NOT NULL CHECK (
                status IN ('queued', 'running', 'completed', 'failed')
            ),
            detail TEXT,
            pdf_data BYTEA,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        """
    )

@app.get("/health")
async def health(response: Response) -> dict[str, bool]:
    checks = {"database": False}
    try:
        connection = await asyncpg.connect(settings.database_url, timeout=3)
        try:
            await connection.fetchval("SELECT 1")
        finally:
            await connection.close()
        checks["database"] = True
    except (asyncpg.PostgresError, OSError, TimeoutError):
        logger.exception("AuditReport database health check failed")


    checks["ok"] = all(checks.values())
    if not checks["ok"]:
        response.status_code = 503
    return checks


@app.get("/api/sites")
async def list_sites(user: UserClaims, connection: Database) -> list[dict]:
    await ensure_audit_tables(connection)
    records = await connection.fetch(
        """
        SELECT id, name, url, created_by, client_id, created_at
        FROM audit_sites
        WHERE $1 <> 'client' OR client_id = $2
        ORDER BY created_at DESC, id DESC
        """,
        user["role"],
        user["sub"],
    )
    return [dict(record) for record in records]


@app.get("/api/clients")
async def list_clients(_admin: AdminClaims, connection: Database) -> list[dict]:
    await ensure_audit_tables(connection)
    records = await connection.fetch(
        """
        SELECT c.user_id AS id, c.name, u.email, c.created_at
        FROM audit_clients AS c
        JOIN users AS u ON u.id = c.user_id
        ORDER BY c.name, c.user_id
        """
    )
    return [dict(record) for record in records]


@app.post("/api/clients", status_code=status.HTTP_201_CREATED)
async def create_client(
    client: ClientCreate,
    _admin: AdminClaims,
    connection: Database,
) -> dict:
    if not client.name.strip():
        raise HTTPException(status_code=422, detail="Client name cannot be blank.")
    if len(client.password.encode("utf-8")) > 72:
        raise HTTPException(
            status_code=422,
            detail="Client passwords must be 72 UTF-8 bytes or fewer.",
        )

    await ensure_audit_tables(connection)
    email = client.email.strip().lower()
    password_hash = bcrypt.hashpw(
        client.password.encode("utf-8"),
        bcrypt.gensalt(),
    ).decode("ascii")
    try:
        async with connection.transaction():
            user = await connection.fetchrow(
                """
                INSERT INTO users (email, password_hash, role)
                VALUES ($1, $2, 'client')
                RETURNING id, email, created_at
                """,
                email,
                password_hash,
            )
            await connection.execute(
                "INSERT INTO audit_clients (user_id, name) VALUES ($1, $2)",
                user["id"],
                client.name.strip(),
            )
    except asyncpg.UniqueViolationError as exc:
        raise HTTPException(status_code=409, detail="An account with this email already exists.") from exc

    return {
        "id": user["id"],
        "name": client.name.strip(),
        "email": user["email"],
        "created_at": user["created_at"],
    }


@app.get("/api/sites/{site_id}/trends")
async def get_site_trends(
    site_id: int,
    user: UserClaims,
    connection: Database,
    months: int = Query(default=12, ge=6, le=12),
) -> list[dict]:
    await ensure_audit_tables(connection)
    site = await connection.fetchrow(
        """
        SELECT id FROM audit_sites
        WHERE id = $1 AND ($2 <> 'client' OR client_id = $3)
        """,
        site_id,
        user["role"],
        user["sub"],
    )
    if site is None:
        raise HTTPException(status_code=404, detail="Website not found.")

    records = await connection.fetch(
        """
        WITH months AS (
            SELECT generate_series(
                date_trunc(
                    'month',
                    CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi'
                ) - ($2 - 1) * INTERVAL '1 month',
                date_trunc(
                    'month',
                    CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi'
                ),
                INTERVAL '1 month'
            ) AS month_start
        )
        SELECT
            to_char(months.month_start, 'YYYY-MM') AS month,
            scores.overall_score, scores.performance_score,
            scores.security_score, scores.grade,
            scores.created_at AS audited_at
        FROM months
        LEFT JOIN LATERAL (
            SELECT overall_score, performance_score, security_score,
                   grade, created_at
            FROM audit_requests
            WHERE site_id = $1
              AND status = 'completed'
              AND created_at >= (
                  months.month_start AT TIME ZONE 'Asia/Karachi'
              )
              AND created_at < (
                  (months.month_start + INTERVAL '1 month')
                  AT TIME ZONE 'Asia/Karachi'
              )
            ORDER BY created_at DESC
            LIMIT 1
        ) AS scores ON TRUE
        ORDER BY months.month_start
        """,
        site_id,
        months,
    )
    return [
        {
            **dict(record),
            "audited_at": (
                record["audited_at"].isoformat()
                if record["audited_at"] is not None
                else None
            ),
        }
        for record in records
    ]


@app.get("/api/sites/{site_id}/audits")
async def list_site_audits(
    site_id: int,
    user: UserClaims,
    connection: Database,
) -> list[dict]:
    await ensure_audit_tables(connection)
    site = await connection.fetchrow(
        """
        SELECT id FROM audit_sites
        WHERE id = $1 AND ($2 <> 'client' OR client_id = $3)
        """,
        site_id,
        user["role"],
        user["sub"],
    )
    if site is None:
        raise HTTPException(status_code=404, detail="Website not found.")

    records = await connection.fetch(
        """
        SELECT r.id, r.site_id, r.status, r.detail, r.created_at,
               r.overall_score, r.performance_score, r.security_score,
               r.ssl_score, r.security_headers_score, r.grade,
               p.status AS pdf_status
        FROM audit_requests AS r
        LEFT JOIN audit_pdf_reports AS p ON p.audit_request_id = r.id
        WHERE r.site_id = $1
        ORDER BY r.created_at DESC
        LIMIT 50
        """,
        site_id,
    )
    return [
        {
            **dict(record),
            "created_at": record["created_at"].isoformat(),
        }
        for record in records
    ]


@app.get("/api/settings/branding")
async def get_branding(_admin: AdminClaims, connection: Database) -> dict:
    await ensure_audit_tables(connection)
    record = await connection.fetchrow(
        """
        SELECT company_name, primary_color, logo_mime, logo_data, updated_at
        FROM audit_branding
        WHERE id = 1
        """
    )
    if record is None:
        raise HTTPException(status_code=500, detail="Brand settings are unavailable.")
    branding = dict(record)
    logo_data = branding.pop("logo_data")
    branding["logo_base64"] = (
        base64.b64encode(logo_data).decode("ascii") if logo_data is not None else None
    )
    return branding


@app.put("/api/settings/branding")
async def update_branding(
    update: BrandingUpdate,
    _admin: AdminClaims,
    connection: Database,
) -> dict:
    if not update.company_name.strip():
        raise HTTPException(status_code=422, detail="Company name cannot be blank.")
    if update.clear_logo and update.logo_base64 is not None:
        raise HTTPException(
            status_code=422,
            detail="Choose either a new logo or clear the existing logo.",
        )

    logo_data = None
    logo_mime = None
    if update.logo_base64 is not None:
        try:
            logo_data = base64.b64decode(update.logo_base64, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise HTTPException(status_code=422, detail="Logo must be valid base64.") from exc
        if not logo_data or len(logo_data) > 1024 * 1024:
            raise HTTPException(status_code=413, detail="Logo size must be at most 1 MB.")
        if logo_data.startswith(b"\x89PNG\r\n\x1a\n"):
            logo_mime = "image/png"
        elif logo_data.startswith(b"\xff\xd8\xff"):
            logo_mime = "image/jpeg"
        else:
            raise HTTPException(
                status_code=422,
                detail="Logo must be a PNG or JPEG image.",
            )
        try:
            width, height = ImageReader(BytesIO(logo_data)).getSize()
        except Exception as exc:
            raise HTTPException(
                status_code=422,
                detail="Logo image data is invalid.",
            ) from exc
        if width < 1 or height < 1 or width > 6000 or height > 3000:
            raise HTTPException(
                status_code=422,
                detail="Logo dimensions must not exceed 6000 by 3000 pixels.",
            )

    await ensure_audit_tables(connection)
    record = await connection.fetchrow(
        """
        INSERT INTO audit_branding (
            id, company_name, primary_color, logo_mime, logo_data
        )
        VALUES (1, $1, $2, $3, $4)
        ON CONFLICT (id) DO UPDATE SET
            company_name = EXCLUDED.company_name,
            primary_color = EXCLUDED.primary_color,
            logo_mime = CASE
                WHEN $5 THEN NULL
                WHEN $3 IS NOT NULL THEN EXCLUDED.logo_mime
                ELSE audit_branding.logo_mime
            END,
            logo_data = CASE
                WHEN $5 THEN NULL
                WHEN $4 IS NOT NULL THEN EXCLUDED.logo_data
                ELSE audit_branding.logo_data
            END,
            updated_at = NOW()
        RETURNING company_name, primary_color, logo_mime, logo_data, updated_at
        """,
        update.company_name.strip(),
        update.primary_color.upper(),
        logo_mime,
        logo_data,
        update.clear_logo,
    )
    if record is None:
        raise HTTPException(status_code=500, detail="Brand settings could not be saved.")
    branding = dict(record)
    saved_logo = branding.pop("logo_data")
    branding["logo_base64"] = (
        base64.b64encode(saved_logo).decode("ascii") if saved_logo is not None else None
    )
    return branding


@app.post("/api/sites", status_code=status.HTTP_201_CREATED)
async def create_site(
    site: SiteCreate,
    admin: AdminClaims,
    connection: Database,
) -> dict:
    if not site.authorization_confirmed:
        raise HTTPException(
            status_code=400,
            detail="Confirm you own this website or are authorized to audit it.",
        )
    if not site.name.strip():
        raise HTTPException(status_code=422, detail="Website name cannot be blank.")

    try:
        safe_url = validate_public_target(site.url)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    await ensure_audit_tables(connection)
    if site.client_id is not None:
        client = await connection.fetchrow(
            "SELECT user_id FROM audit_clients WHERE user_id = $1",
            site.client_id,
        )
        if client is None:
            raise HTTPException(status_code=404, detail="Client account not found.")
    try:
        record = await connection.fetchrow(
            """
            INSERT INTO audit_sites (
                name, url, created_by, client_id, authorization_confirmed
            )
            VALUES ($1, $2, $3, $4, TRUE)
            RETURNING id, name, url, created_by, client_id, created_at
            """,
            site.name.strip(),
            safe_url,
            admin["sub"],
            site.client_id,
        )
    except asyncpg.UniqueViolationError as exc:
        raise HTTPException(status_code=409, detail="This website is already registered.") from exc
    return dict(record)


@app.post("/api/sites/{site_id}/audits", status_code=status.HTTP_202_ACCEPTED)
async def request_audit(
    site_id: int,
    admin: AdminClaims,
    connection: Database,
) -> dict[str, str | UUID]:
    await ensure_audit_tables(connection)
    site = await connection.fetchrow("SELECT id FROM audit_sites WHERE id = $1", site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="Website not found.")

    request_id = uuid4()
    await connection.execute(
        """
        INSERT INTO audit_requests (id, site_id, created_by, status)
        VALUES ($1, $2, $3, 'queued')
        """,
        request_id,
        site_id,
        admin["sub"],
    )
    try:
        celery_app.send_task(
            "app.tasks.run_audit_request",
            args=[str(request_id)],
            task_id=str(request_id),
        )
    except Exception as exc:
        logger.exception("Could not queue audit request %s", request_id)
        await connection.execute(
            "UPDATE audit_requests SET status = 'failed', detail = 'Queue unavailable' WHERE id = $1",
            request_id,
        )
        raise HTTPException(
            status_code=503,
            detail="Audit request was saved but could not be queued. Please retry.",
        ) from exc

    return {
        "id": request_id,
        "status": "queued",
        "detail": "Queued. Check this request ID for its saved audit results and status.",
    }


@app.post("/api/audits/{request_id}/pdf", status_code=status.HTTP_202_ACCEPTED)
async def request_audit_pdf(
    request_id: UUID,
    user: UserClaims,
    connection: Database,
) -> dict[str, str]:
    await ensure_audit_tables(connection)
    audit = await connection.fetchrow(
        """
        SELECT r.status
        FROM audit_requests AS r
        JOIN audit_sites AS s ON s.id = r.site_id
        WHERE r.id = $1 AND ($2 <> 'client' OR s.client_id = $3)
        """,
        request_id,
        user["role"],
        user["sub"],
    )
    if audit is None:
        raise HTTPException(status_code=404, detail="Audit request not found.")
    if audit["status"] != "completed":
        raise HTTPException(
            status_code=409,
            detail="A PDF can only be generated for a completed audit.",
        )

    existing = await connection.fetchrow(
        "SELECT status FROM audit_pdf_reports WHERE audit_request_id = $1",
        request_id,
    )
    if existing is not None and existing["status"] in {"queued", "running", "completed"}:
        return {"status": existing["status"], "detail": "PDF generation status returned."}

    await connection.execute(
        """
        INSERT INTO audit_pdf_reports (audit_request_id, status)
        VALUES ($1, 'queued')
        ON CONFLICT (audit_request_id) DO UPDATE SET
            status = 'queued', detail = NULL, pdf_data = NULL, updated_at = NOW()
        """,
        request_id,
    )
    try:
        celery_app.send_task(
            "app.tasks.generate_audit_pdf",
            args=[str(request_id)],
        )
    except Exception as exc:
        logger.exception("Could not queue PDF generation for audit %s", request_id)
        await connection.execute(
            """
            UPDATE audit_pdf_reports
            SET status = 'failed', detail = 'Queue unavailable', updated_at = NOW()
            WHERE audit_request_id = $1
            """,
            request_id,
        )
        raise HTTPException(
            status_code=503,
            detail="PDF generation could not be queued. Please retry.",
        ) from exc
    return {"status": "queued", "detail": "PDF generation queued."}


@app.get("/api/audits/{request_id}/pdf")
async def get_audit_pdf_status(
    request_id: UUID,
    user: UserClaims,
    connection: Database,
) -> dict[str, str | None]:
    await ensure_audit_tables(connection)
    record = await connection.fetchrow(
        """
        SELECT p.status, p.detail
        FROM audit_pdf_reports AS p
        JOIN audit_requests AS r ON r.id = p.audit_request_id
        JOIN audit_sites AS s ON s.id = r.site_id
        WHERE p.audit_request_id = $1
          AND ($2 <> 'client' OR s.client_id = $3)
        """,
        request_id,
        user["role"],
        user["sub"],
    )
    if record is None:
        raise HTTPException(status_code=404, detail="PDF report not found.")
    return {
        "status": record["status"],
        "detail": record["detail"],
        "download_url": (
            f"/api/audits/{request_id}/pdf/download"
            if record["status"] == "completed"
            else None
        ),
    }


@app.get("/api/audits/{request_id}/pdf/download")
async def download_audit_pdf(
    request_id: UUID,
    user: UserClaims,
    connection: Database,
) -> Response:
    await ensure_audit_tables(connection)
    record = await connection.fetchrow(
        """
        SELECT p.status, p.pdf_data, s.name
        FROM audit_pdf_reports AS p
        JOIN audit_requests AS r ON r.id = p.audit_request_id
        JOIN audit_sites AS s ON s.id = r.site_id
        WHERE p.audit_request_id = $1
          AND ($2 <> 'client' OR s.client_id = $3)
        """,
        request_id,
        user["role"],
        user["sub"],
    )
    if record is None:
        raise HTTPException(status_code=404, detail="PDF report not found.")
    if record["status"] != "completed" or record["pdf_data"] is None:
        raise HTTPException(status_code=409, detail="PDF report is not ready yet.")
    filename = re.sub(r"[^A-Za-z0-9_-]+", "-", record["name"]).strip("-") or "audit"
    return Response(
        content=bytes(record["pdf_data"]),
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="shield-audit-{filename}-{str(request_id)[:8]}.pdf"'
        },
    )


@app.get("/api/audits/{request_id}")
async def get_audit_request(
    request_id: UUID,
    user: UserClaims,
    connection: Database,
) -> dict:
    await ensure_audit_tables(connection)
    record = await connection.fetchrow(
        """
        SELECT r.id, r.site_id, r.status, r.detail, r.results, r.created_at,
               r.overall_score, r.performance_score, r.security_score,
               r.ssl_score, r.security_headers_score, r.grade
        FROM audit_requests AS r
        JOIN audit_sites AS s ON s.id = r.site_id
        WHERE r.id = $1 AND ($2 <> 'client' OR s.client_id = $3)
        """,
        request_id,
        user["role"],
        user["sub"],
    )
    if record is None:
        raise HTTPException(status_code=404, detail="Audit request not found.")
    audit_request = dict(record)
    if isinstance(audit_request["results"], str):
        audit_request["results"] = json.loads(audit_request["results"])
    return audit_request
