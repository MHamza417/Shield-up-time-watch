from datetime import date

from app import tasks
from app.celery_app import celery_app


def test_monthly_schedule_uses_pakistan_time_on_first_day():
    schedule = celery_app.conf.beat_schedule["monthly-authorized-website-audits"]["schedule"]

    assert celery_app.conf.timezone == "Asia/Karachi"
    assert schedule.minute == {0}
    assert schedule.hour == {9}
    assert schedule.day_of_month == {1}


def test_monthly_task_queues_authorized_sites_once_per_month(monkeypatch):
    class FakeConnection:
        def __init__(self):
            self.insert_args = None

        async def fetch(self, query, *_args):
            assert "authorization_confirmed IS TRUE" in query
            return [{"id": 12, "created_by": 4}]

        async def fetchrow(self, query, *args):
            assert "ON CONFLICT (site_id, schedule_month)" in query
            self.insert_args = args
            return {"id": args[0]}

        async def execute(self, *_args):
            raise AssertionError("A successful queue must not be marked failed.")

        async def close(self):
            return None

    connection = FakeConnection()
    queued = []

    async def fake_connect(*_args, **_kwargs):
        return connection

    monkeypatch.setattr(tasks.asyncpg, "connect", fake_connect)
    monkeypatch.setattr(tasks, "_current_schedule_month", lambda: date(2026, 8, 1))
    monkeypatch.setattr(
        tasks.celery_app,
        "send_task",
        lambda name, *, args, task_id: queued.append((name, args, task_id)),
    )

    result = tasks.schedule_monthly_audits.run()

    assert result == {"queued": 1}
    assert connection.insert_args[1:] == (12, 4, date(2026, 8, 1))
    assert queued == [
        (
            "app.tasks.run_audit_request",
            [str(connection.insert_args[0])],
            str(connection.insert_args[0]),
        )
    ]


def test_monthly_task_does_not_enqueue_completed_monthly_audit(monkeypatch):
    class FakeConnection:
        async def fetch(self, *_args):
            return [{"id": 12, "created_by": 4}]

        async def fetchrow(self, *_args):
            return None

        async def execute(self, *_args):
            raise AssertionError("A completed request must not be changed.")

        async def close(self):
            return None

    async def fake_connect(*_args, **_kwargs):
        return FakeConnection()

    queued = []
    monkeypatch.setattr(tasks.asyncpg, "connect", fake_connect)
    monkeypatch.setattr(tasks, "_current_schedule_month", lambda: date(2026, 8, 1))
    monkeypatch.setattr(
        tasks.celery_app,
        "send_task",
        lambda *_args, **_kwargs: queued.append(True),
    )

    assert tasks.schedule_monthly_audits.run() == {"queued": 0}
    assert queued == []
