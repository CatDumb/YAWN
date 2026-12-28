"""Two real transactions at once. SQLite ignores row locks, so these need PostgreSQL."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier

import pytest
from django.db import connection
from django.test import Client
from django.utils import timezone

from apps.accounts.models import Company, CompanyMembership, ManagerAssignment, User
from apps.audit.models import AuditEvent
from apps.work_logs import approvals, lifecycle, services
from apps.work_logs.models import FiscalPeriod, WorkInOfficeRecord

pytestmark = [
    pytest.mark.django_db(transaction=True),
    pytest.mark.skipif(
        connection.vendor != "postgresql", reason="Set TEST_DATABASE_URL to a PostgreSQL server."
    ),
]


@pytest.fixture
def pair():
    company = Company.objects.create(name="Yawn", slug="yawn")
    employee, manager = (
        CompanyMembership.objects.create(
            user=User.objects.create_user(email=f"{role}@example.com"), company=company, role=role
        )
        for role in ("employee", "manager")
    )
    ManagerAssignment.objects.create(
        manager=manager, employee=employee, effective_from=timezone.localdate()
    )
    return employee, manager


def race(monkeypatch, module, user, requests):
    """Send all requests at once, each held at its first lock until every one has arrived."""
    barrier = Barrier(len(requests), timeout=20)
    lock_wio_period = module.lock_wio_period

    def lock_together(**kwargs):
        barrier.wait()
        return lock_wio_period(**kwargs)

    monkeypatch.setattr(module, "lock_wio_period", lock_together)
    clients = [Client() for _ in requests]
    for client in clients:
        client.force_login(user)

    def send(client, url, body):
        try:
            return client.post(url, body, content_type="application/json").status_code
        finally:
            connection.close()

    with ThreadPoolExecutor(len(requests)) as pool:
        futures = [
            pool.submit(send, client, *request)
            for client, request in zip(clients, requests, strict=True)
        ]
        return [future.result(timeout=60) for future in futures]


@pytest.mark.parametrize("second_action", ["approve", "reject"])
def test_two_decisions_on_one_claim_keep_exactly_one(monkeypatch, pair, second_action):
    employee, manager = pair
    record = services.save_record(
        employee=employee, work_date=timezone.localdate(), location_choice="in_office"
    )
    url = f"/api/v1/approvals/{record.pk}"

    statuses = race(
        monkeypatch,
        approvals,
        manager.user,
        [
            (f"{url}/approve/", {"version": 1}),
            (f"{url}/{second_action}/", {"version": 1, "reason": "No badge"}),
        ],
    )

    assert sorted(statuses) == [200, 409]
    record.refresh_from_db()
    winner = "approve" if statuses[0] == 200 else second_action
    assert record.review_state == {"approve": "approved", "reject": "rejected"}[winner]
    assert record.version == 2
    decisions = ("work_logs.record_approved", "work_logs.record_rejected")
    assert AuditEvent.objects.filter(event_type__in=decisions).count() == 1


def test_two_submissions_for_one_date_create_one_record(monkeypatch, pair):
    employee, _ = pair
    body = {"work_date": str(timezone.localdate()), "location_choice": "in_office"}

    statuses = race(
        monkeypatch,
        services,
        employee.user,
        [("/api/v1/work-in-office/", {**body, "note": note}) for note in ("one", "two")],
    )

    assert sorted(statuses) == [201, 409]
    record = WorkInOfficeRecord.objects.get()
    assert record.note == ("one" if statuses[0] == 201 else "two")
    assert record.version == 1
    assert AuditEvent.objects.filter(event_type="work_logs.record_submitted").count() == 1


def test_two_companies_advance_at_once_without_deadlock(monkeypatch, db):
    companies = [Company.objects.create(name=slug, slug=slug) for slug in ("a", "b")]
    start = timezone.localdate() + timedelta(days=10)
    for company in companies:
        FiscalPeriod.objects.create(company=company, name="FY", start_date=start, end_date=start)
    barrier = Barrier(2, timeout=20)
    synchronize = lifecycle.synchronize_current_base_locations

    def synchronize_together(**kwargs):
        barrier.wait()  # Both transactions already hold their own company lock.
        return synchronize(**kwargs)

    monkeypatch.setattr(lifecycle, "synchronize_current_base_locations", synchronize_together)

    def advance(company):
        try:
            return lifecycle.advance_fiscal_period_states(company=company)
        finally:
            connection.close()

    with ThreadPoolExecutor(2) as pool:
        assert list(pool.map(advance, companies)) == [0, 0]
