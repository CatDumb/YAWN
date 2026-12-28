"""Limits and holds under real concurrency. SQLite ignores row locks, so these need PostgreSQL."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event
from time import sleep

import pytest
from django.db import connection, transaction
from django.utils import timezone

from apps.evidence import services
from apps.evidence.models import EvidenceHold, EvidenceImage
from apps.work_logs import finalization
from apps.work_logs.models import FiscalPeriod, ProjectStatusRule
from apps.work_logs.services import save_record
from tests.test_evidence import DAY, World, files, move_clock, photo, upload_url

pytestmark = [
    pytest.mark.django_db(transaction=True),
    pytest.mark.skipif(
        connection.vendor != "postgresql", reason="Set TEST_DATABASE_URL to a PostgreSQL server."
    ),
]


@pytest.fixture
def world():
    return World()


def together(*calls):
    """Run every call in its own thread and connection; return results in order."""

    def run(call):
        try:
            return call()
        finally:
            connection.close()

    with ThreadPoolExecutor(len(calls)) as pool:
        return [future.result(timeout=60) for future in [pool.submit(run, call) for call in calls]]


def upload_at_once(monkeypatch, world, records):
    barrier = Barrier(len(records), timeout=20)
    reserve = services._reserve

    def reserve_together(*args):
        barrier.wait()
        return reserve(*args)

    monkeypatch.setattr(services, "_reserve", reserve_together)

    def upload(record):
        client = world.client(world.employee)
        return lambda: client.post(upload_url(record), {"image": photo()}).status_code

    return together(*(upload(record) for record in records))


def test_simultaneous_uploads_cannot_exceed_three_images(monkeypatch, world):
    record = world.draft()
    statuses = upload_at_once(monkeypatch, world, [record] * 6)
    assert sorted(statuses) == [201, 201, 201, 400, 400, 400]
    assert EvidenceImage.objects.live().count() == len(files()) == 3


def test_simultaneous_uploads_to_two_records_share_the_hourly_limit(monkeypatch, world):
    monkeypatch.setattr(services, "MAX_UPLOADS_PER_HOUR", 2)
    first = world.draft()
    second = save_record(employee=world.employee, work_date=world.today - DAY, save_as_draft=True)
    statuses = upload_at_once(monkeypatch, world, [first, second] * 2)
    assert sorted(statuses) == [201, 201, 429, 429]
    assert EvidenceImage.objects.count() == len(files()) == 2


def expired_record(world, settings):
    record = world.draft()
    world.add(record)
    world.approve(world.submit(record))
    move_clock(settings, 91 * DAY)
    return record


def test_purge_waits_for_a_hold_in_progress_and_respects_it(world, settings):
    record = expired_record(world, settings)

    def purge():
        try:
            return services.purge_expired()
        finally:
            connection.close()

    with ThreadPoolExecutor(1) as pool:
        with transaction.atomic():
            services.place_hold(record_id=record.pk, actor=world.hr.user, reason="Dispute")
            running = pool.submit(purge)
            with pytest.raises(TimeoutError):
                running.result(timeout=1)
        assert running.result(timeout=30) == (0, 0)
    assert len(files()) == EvidenceImage.objects.live().count() == 1


@pytest.mark.parametrize("attempt", range(5))
def test_hold_and_two_purges_at_once_never_half_delete(world, settings, attempt):
    record = expired_record(world, settings)
    barrier = Barrier(3, timeout=20)

    def purge():
        barrier.wait()
        return services.purge_expired()

    def hold():
        barrier.wait()
        services.place_hold(record_id=record.pk, actor=world.hr.user, reason="Dispute")

    together(purge, purge, hold)
    assert EvidenceHold.objects.count() == 1
    assert len(files()) == EvidenceImage.objects.live().count()
    assert EvidenceImage.objects.filter(deleted_at__isnull=True).count() == len(files())


def wait_for_blocked_connection():
    """Return once another connection waits for a lock."""
    for _ in range(200):
        with connection.cursor() as cursor:
            # Inside a transaction PostgreSQL would otherwise repeat its first answer.
            cursor.execute("SELECT pg_stat_clear_snapshot()")
            cursor.execute(
                "SELECT count(*) FROM pg_stat_activity"
                " WHERE datname = current_database() AND wait_event_type = 'Lock'"
            )
            if cursor.fetchone()[0]:
                return
        sleep(0.05)
    raise AssertionError("The hold never had to wait.")


@pytest.mark.parametrize("action", ["place_hold", "release_hold"])
@pytest.mark.parametrize("other", ["upload", "finalization"])
def test_hold_waits_for_other_writes_without_deadlock(monkeypatch, world, action, other):
    record = world.draft()
    world.add(record)
    if other == "finalization":
        world.approve(world.submit(record))
        for status in ProjectStatusRule.AssignmentStatus.values:
            ProjectStatusRule.objects.create(
                company=world.company,
                assignment_status=status,
                expected_fraction="0.5",
                effective_from=world.today + DAY,
            )
        ProjectStatusRule.objects.update(effective_from=world.today - 30 * DAY)
        period = FiscalPeriod.objects.create(
            company=world.company,
            name="FY",
            start_date=world.today - 3 * DAY,
            end_date=world.today,
            state=FiscalPeriod.State.RECONCILIATION,
            reconciliation_cutoff=timezone.now() + DAY,
        )
        FiscalPeriod.objects.filter(pk=period.pk).update(reconciliation_cutoff=timezone.now())
    if action == "release_hold":
        services.place_hold(record_id=record.pk, actor=world.hr.user, reason="Dispute")

    locked = Event()
    module, name = (
        (services, "lock_wio_period")
        if other == "upload"
        else (finalization, "expire_pending_for_period")
    )
    original = getattr(module, name)

    def pause_after_locking(*args, **kwargs):
        result = original(*args, **kwargs)
        if not locked.is_set():
            locked.set()
            wait_for_blocked_connection()
        return result

    monkeypatch.setattr(module, name, pause_after_locking)

    def hold():
        assert locked.wait(20)
        getattr(services, action)(record_id=record.pk, actor=world.hr.user, reason="Dispute")

    def write():
        if other == "upload":
            return world.add(record)
        return finalization.run_finalization(period.pk)

    together(write, hold)
    assert EvidenceHold.objects.exists() == (action == "place_hold")
    if other == "upload":
        assert EvidenceImage.objects.live().count() == 2
    else:
        period.refresh_from_db()
        assert period.state == FiscalPeriod.State.FINAL


def test_upload_racing_draft_deletion_leaves_no_file(monkeypatch, world):
    record = world.draft()
    mark_stored = services._mark_stored

    def delete_first(**kwargs):
        response = world.client(world.employee).delete(
            f"/api/v1/work-in-office/{record.pk}/?version=1"
        )
        assert response.status_code == 204
        return mark_stored(**kwargs)

    monkeypatch.setattr(services, "_mark_stored", delete_first)
    response = world.client(world.employee).post(upload_url(record), {"image": photo()})
    assert response.status_code == 409
    assert files() == []
    assert not EvidenceImage.objects.filter(deleted_at__isnull=True).exists()
