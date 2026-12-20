from celery import Celery
from celery.schedules import crontab

from app.settings import settings

def _sqlalchemy_url() -> str:
    url = settings.database_url
    url = url.replace("postgresql+asyncpg://", "postgresql+psycopg2://", 1)
    url = url.replace("postgres://", "postgresql+psycopg2://", 1)
    url = url.replace("postgresql://", "postgresql+psycopg2://", 1)
    return url

database_url = _sqlalchemy_url()
celery_app = Celery(
    "shield_audit_report",
    broker=f"sqla+{database_url}",
    backend=f"db+{database_url}",
)

celery_app.conf.update(
    task_serializer="json",
    accept_content=["json"],
    result_serializer="json",
    timezone="Asia/Karachi",
    enable_utc=True,
    include=["app.tasks"],
    beat_schedule={
        "monthly-authorized-website-audits": {
            "task": "app.tasks.schedule_monthly_audits",
            "schedule": crontab(minute=0, hour=9, day_of_month=1),
        },
    },
)


@celery_app.task(name="app.celery_app.healthcheck")
def healthcheck_task() -> str:
    return "ok"
