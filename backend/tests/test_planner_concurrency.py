from datetime import date
from threading import Barrier, Thread

import pytest
from django.db import connection
from django.test import Client

from apps.accounts.models import Company, CompanyMembership, User
from apps.work_logs.models import FiscalPeriod, WorkIntentionOccurrence, WorkIntentionSeries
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
