from datetime import UTC, date, datetime
from threading import Barrier, Event, Thread

import pytest
from django.db import connection
from django.test import Client

from apps.accounts.models import Company, CompanyMembership, User
from apps.work_logs import finalization, planner_views
from apps.work_logs.models import (
    FiscalPeriod,
    ProjectStatusRule,
    WorkIntentionOccurrence,
    WorkIntentionSeries,
)
from apps.work_logs.planner import save_intentions

pytestmark = [
    pytest.mark.django_db(transaction=True),
    pytest.mark.skipif(connection.vendor == "sqlite", reason="SQLite ignores row locks"),
]
MONDAY = date(2026, 7, 27)
TUESDAY = date(2026, 7, 28)


@pytest.fixture
def employee():
    company = Company.objects.create(name="Yawn", slug="yawn")
    FiscalPeriod.objects.create(
        company=company,
        name="Current",
        start_date=date(2026, 7, 1),
        end_date=date(2026, 7, 31),
        state=FiscalPeriod.State.ACTIVE,
    )
    user = User.objects.create_user(email="planner@example.com")
    return CompanyMembership.objects.create(user=user, company=company)


def run_together(user, *requests):
    barrier = Barrier(len(requests))
    statuses = []

    def run(send):
        client = Client()
        client.force_login(user)
        barrier.wait()
        try:
            statuses.append(send(client).status_code)
        finally:
            connection.close()

    threads = [Thread(target=run, args=(send,)) for send in requests]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    return sorted(statuses)


def test_two_saves_for_one_date_do_not_fail(employee):
    def save(client):
        return client.post(
            "/api/v1/planner/",
            {
                "start_date": MONDAY.isoformat(),
                "end_date": "2026-07-31",
                "location": "office",
                "commitment": "firm",
            },
            content_type="application/json",
        )

    assert run_together(employee.user, save, save, save) == [201, 201, 201]
    assert WorkIntentionOccurrence.objects.count() == 5
    assert WorkIntentionSeries.objects.count() == 1


def test_deleting_the_last_two_occurrences_together_removes_the_series(employee):
    records = save_intentions(
        employee=employee,
        start=MONDAY,
        end=TUESDAY,
        location="office",
        commitment="firm",
        note="Private",
    )
    deletes = [
        lambda client, pk=record.pk: client.delete(f"/api/v1/planner/{pk}/?version=1")
        for record in records
    ]

    assert run_together(employee.user, *deletes) == [204, 204]
    assert not WorkIntentionSeries.objects.exists()


def test_finalization_and_a_planner_delete_do_not_deadlock(monkeypatch, employee):
    old = FiscalPeriod.objects.create(
        company=employee.company,
        name="Old",
        start_date=date(2026, 6, 1),
        end_date=date(2026, 6, 30),
        reconciliation_cutoff=datetime(2026, 7, 14, tzinfo=UTC),
        state=FiscalPeriod.State.RECONCILIATION,
    )
    for status in ProjectStatusRule.AssignmentStatus.values:
        ProjectStatusRule.objects.create(
            company=employee.company,
            assignment_status=status,
            effective_from=old.start_date,
            expected_fraction="0.50",
        )
    record = WorkIntentionOccurrence.objects.create(
        employee=employee, date=date(2026, 6, 10), location="office", commitment="firm"
    )
    membership_locked, purged = Event(), Event()
    lock_planner = planner_views.lock_planner
    purge = finalization.purge_intentions_for_period

    def lock_then_wait_for_purge(locked_employee):
        lock_planner(locked_employee)
        membership_locked.set()
        # Times out once the purge waits for this membership, which is the wanted order.
        purged.wait(1)

    def purge_and_signal(period):
        result = purge(period)
        purged.set()
        return result

    monkeypatch.setattr(planner_views, "lock_planner", lock_then_wait_for_purge)
    monkeypatch.setattr(finalization, "purge_intentions_for_period", purge_and_signal)
    errors = []

    def finalize():
        membership_locked.wait(10)
        try:
            finalization.run_finalization(old.pk)
        except Exception as error:
            errors.append(error)
        finally:
            connection.close()

    thread = Thread(target=finalize)
    thread.start()
    statuses = run_together(
        employee.user,
        lambda client: client.delete(f"/api/v1/planner/{record.pk}/?version=1"),
    )
    thread.join()

    assert (statuses, errors) == ([204], [])
    old.refresh_from_db()
    assert old.state == FiscalPeriod.State.FINAL
    assert not WorkIntentionOccurrence.objects.exists()
