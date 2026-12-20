import asyncio
import json
import logging
from datetime import date, datetime
from zoneinfo import ZoneInfo
from uuid import UUID, uuid4

import asyncpg

from app.audit import audit_website
from app.celery_app import celery_app
from app.lighthouse import LighthouseError, run_lighthouse
from app.pdf_reports import build_audit_pdf
from app.scoring import score_audit
from app.settings import settings

logger = logging.getLogger(__name__)


def _current_schedule_month() -> date:
    return datetime.now(ZoneInfo("Asia/Karachi")).date().replace(day=1)


async def _queue_monthly_audits(schedule_month: date) -> dict[str, int]:
    connection = await asyncpg.connect(settings.database_url, timeout=5)
    queued = 0
    try:
        sites = await connection.fetch(
            """
            SELECT id, created_by
            FROM audit_sites
            WHERE authorization_confirmed IS TRUE
            ORDER BY id
            """
        )
        for site in sites:
            request_id = uuid4()
            record = await connection.fetchrow(
                """
                INSERT INTO audit_requests (
                    id, site_id, created_by, status, schedule_month
                )
                VALUES ($1, $2, $3, 'queued', $4)
                ON CONFLICT (site_id, schedule_month)
                    WHERE schedule_month IS NOT NULL
                DO UPDATE SET status = 'queued', detail = NULL
                WHERE audit_requests.status = 'queued'
                   OR (
                       audit_requests.status = 'failed'
                       AND audit_requests.detail = 'Queue unavailable'
                   )
                RETURNING id
                """,
                request_id,
                site["id"],
                site["created_by"],
                schedule_month,
            )
            if record is None:
                continue
            try:
                celery_app.send_task(
                    "app.tasks.run_audit_request",
                    args=[str(record["id"])],
                    task_id=str(record["id"]),
                )
            except Exception:
                logger.exception(
                    "Could not queue monthly audit for site %s", site["id"]
                )
                await connection.execute(
                    """
                    UPDATE audit_requests
                    SET status = 'failed', detail = 'Queue unavailable'
                    WHERE id = $1 AND status = 'queued'
                    """,
                    record["id"],
                )
                raise
            queued += 1
        return {"queued": queued}
    finally:
        await connection.close()


async def _load_queued_request(request_id: UUID) -> str:
    connection = await asyncpg.connect(settings.database_url, timeout=5)
    try:
        record = await connection.fetchrow(
            """
            SELECT s.url, s.authorization_confirmed, r.status
            FROM audit_requests AS r
            JOIN audit_sites AS s ON s.id = r.site_id
            WHERE r.id = $1
            """,
            request_id,
        )
        if record is None:
            raise ValueError(f"Audit request {request_id} was not found.")
        if record["status"] != "queued":
            raise ValueError(f"Audit request {request_id} is not queued.")
        if not record["authorization_confirmed"]:
            raise ValueError(f"Audit request {request_id} has no authorization confirmation.")
        command = await connection.execute(
            """
            UPDATE audit_requests
            SET status = 'running', detail = NULL
            WHERE id = $1 AND status = 'queued'
            """,
            request_id,
        )
        if command != "UPDATE 1":
            raise ValueError(f"Audit request {request_id} was already claimed.")
        return str(record["url"])
    finally:
        await connection.close()


async def _save_audit_result(request_id: UUID, result: dict) -> None:
    scores = score_audit(result)
    connection = await asyncpg.connect(settings.database_url, timeout=5)
    try:
        await connection.execute(
            """
            UPDATE audit_requests
            SET status = 'completed', detail = NULL, results = $2::jsonb,
                overall_score = $3, performance_score = $4, security_score = $5,
                ssl_score = $6, security_headers_score = $7, grade = $8
            WHERE id = $1
            """,
            request_id,
            json.dumps(result),
            scores["overall_score"],
            scores["performance_score"],
            scores["security_score"],
            scores["ssl_score"],
            scores["security_headers_score"],
            scores["grade"],
        )
    finally:
        await connection.close()


async def _save_audit_failure(request_id: UUID, detail: str) -> None:
    connection = await asyncpg.connect(settings.database_url, timeout=5)
    try:
        await connection.execute(
            """
            UPDATE audit_requests
            SET status = 'failed', detail = $2
            WHERE id = $1
            """,
            request_id,
            detail[:500],
        )
    finally:
        await connection.close()


async def _save_pdf_failure(request_id: UUID, detail: str) -> None:
    connection = await asyncpg.connect(settings.database_url, timeout=5)
    try:
        await connection.execute(
            """
            UPDATE audit_pdf_reports
            SET status = 'failed', detail = $2, updated_at = NOW()
            WHERE audit_request_id = $1 AND status = 'running'
            """,
            request_id,
            detail[:500],
        )
    finally:
        await connection.close()


async def _generate_pdf(audit_request_id: str) -> dict[str, str]:
    request_id = UUID(audit_request_id)
    connection = await asyncpg.connect(settings.database_url, timeout=5)
    claimed = False
    try:
        record = await connection.fetchrow(
            """
            SELECT r.id, r.site_id, r.status, r.results, r.overall_score,
                   r.performance_score, r.security_score, r.ssl_score,
                   r.security_headers_score, r.grade, r.created_at,
                   s.name AS site_name, COALESCE(c.name, s.name) AS client_name,
                   s.url,
                   b.company_name, b.primary_color, b.logo_data
            FROM audit_requests AS r
            JOIN audit_sites AS s ON s.id = r.site_id
            LEFT JOIN audit_clients AS c ON c.user_id = s.client_id
            CROSS JOIN audit_branding AS b
            WHERE r.id = $1 AND b.id = 1
            """,
            request_id,
        )
        if record is None:
            raise ValueError(f"Completed audit {request_id} was not found.")
        if record["status"] != "completed":
            raise ValueError(f"Audit {request_id} is not completed.")

        pdf_status = await connection.fetchrow(
            "SELECT status FROM audit_pdf_reports WHERE audit_request_id = $1",
            request_id,
        )
        if pdf_status is None:
            raise ValueError(f"PDF request for audit {request_id} was not found.")
        if pdf_status["status"] != "queued":
            return {"status": pdf_status["status"], "request_id": str(request_id)}
        command = await connection.execute(
            """
            UPDATE audit_pdf_reports
            SET status = 'running', detail = NULL, updated_at = NOW()
            WHERE audit_request_id = $1 AND status = 'queued'
            """,
            request_id,
        )
        if command != "UPDATE 1":
            return {"status": "already_claimed", "request_id": str(request_id)}
        claimed = True

        if isinstance(record["results"], str):
            results = json.loads(record["results"])
        else:
            results = record["results"]
        previous = await connection.fetchrow(
            """
            SELECT overall_score, performance_score, security_score
            FROM audit_requests
            WHERE site_id = $1 AND status = 'completed'
              AND created_at >= (
                  date_trunc(
                      'month',
                      $2::timestamptz AT TIME ZONE 'Asia/Karachi'
                  ) - INTERVAL '1 month'
              ) AT TIME ZONE 'Asia/Karachi'
              AND created_at < (
                  date_trunc(
                      'month',
                      $2::timestamptz AT TIME ZONE 'Asia/Karachi'
                  )
              ) AT TIME ZONE 'Asia/Karachi'
            ORDER BY created_at DESC
            LIMIT 1
            """,
            record["site_id"],
            record["created_at"],
        )
        trend_summary = {"previous_month": None}
        if previous is not None:
            current_month = record["created_at"].astimezone(
                ZoneInfo("Asia/Karachi")
            ).strftime("%Y-%m")
            year, month = (int(value) for value in current_month.split("-"))
            if month == 1:
                previous_date = date(year - 1, 12, 1)
            else:
                previous_date = date(year, month - 1, 1)
            previous_month = previous_date.strftime("%Y-%m")
            trend_summary = {
                "previous_month": previous_month,
                "overall_change": (
                    record["overall_score"] - previous["overall_score"]
                    if record["overall_score"] is not None
                    and previous["overall_score"] is not None
                    else None
                ),
                "performance_change": (
                    record["performance_score"] - previous["performance_score"]
                    if record["performance_score"] is not None
                    and previous["performance_score"] is not None
                    else None
                ),
                "security_change": (
                    record["security_score"] - previous["security_score"]
                    if record["security_score"] is not None
                    and previous["security_score"] is not None
                    else None
                ),
            }
        payload = {
            "branding": {
                "company_name": record["company_name"],
                "primary_color": record["primary_color"],
                "logo_data": record["logo_data"],
            },
            "client_name": record["client_name"],
            "site_name": record["site_name"],
            "url": record["url"],
            "audited_at": record["created_at"].isoformat(),
            "overall_score": record["overall_score"],
            "performance_score": record["performance_score"],
            "security_score": record["security_score"],
            "ssl_score": record["ssl_score"],
            "security_headers_score": record["security_headers_score"],
            "grade": record["grade"],
            "results": results,
            "trend_summary": trend_summary,
        }
    except Exception as exc:
        if claimed:
            logger.exception("Could not prepare PDF data for audit %s", request_id)
            await _save_pdf_failure(request_id, str(exc))
        raise
    finally:
        await connection.close()

    try:
        pdf_data = await asyncio.to_thread(build_audit_pdf, payload)
    except Exception as exc:
        logger.exception("Could not generate PDF for audit %s", request_id)
        if claimed:
            await _save_pdf_failure(request_id, str(exc))
        raise

    connection = await asyncpg.connect(settings.database_url, timeout=5)
    try:
        await connection.execute(
            """
            UPDATE audit_pdf_reports
            SET status = 'completed', detail = NULL, pdf_data = $2, updated_at = NOW()
            WHERE audit_request_id = $1 AND status = 'running'
            """,
            request_id,
            pdf_data,
        )
    finally:
        await connection.close()
    return {"status": "completed", "request_id": str(request_id)}


async def _perform_audit(audit_request_id: str) -> dict[str, str]:
    request_id = UUID(audit_request_id)
    claimed = False
    try:
        url = await _load_queued_request(request_id)
        claimed = True
        result = await asyncio.to_thread(audit_website, url)
        try:
            result["lighthouse"] = await run_lighthouse(url)
        except LighthouseError as exc:
            logger.warning("Lighthouse failed for audit request %s: %s", request_id, exc)
            result["lighthouse"] = {
                "score": None,
                "error": str(exc),
                "metrics": {},
                "opportunities": [],
            }
        await _save_audit_result(request_id, result)
    except Exception as exc:
        logger.exception("Audit request %s failed", request_id)
        if claimed:
            await _save_audit_failure(request_id, str(exc))
        raise
    return {"status": "completed", "request_id": str(request_id)}


@celery_app.task(name="app.tasks.run_audit_request")
def run_audit_request(audit_request_id: str) -> dict[str, str]:
    return asyncio.run(_perform_audit(audit_request_id))


@celery_app.task(
    bind=True,
    name="app.tasks.schedule_monthly_audits",
    max_retries=None,
)
def schedule_monthly_audits(self) -> dict[str, int]:
    try:
        return asyncio.run(_queue_monthly_audits(_current_schedule_month()))
    except Exception as exc:
        logger.exception("Monthly audit scheduling failed")
        raise self.retry(exc=exc, countdown=60) from exc


@celery_app.task(name="app.tasks.generate_audit_pdf")
def generate_audit_pdf(audit_request_id: str) -> dict[str, str]:
    return asyncio.run(_generate_pdf(audit_request_id))
