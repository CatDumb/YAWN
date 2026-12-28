"""Two real transactions at once. SQLite ignores row locks, so these need PostgreSQL."""

import time
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier, Event, local

import pytest
from django.db import connection, transaction
from django.test import Client
from django.utils import timezone

from apps.accounts.admin import ManagerAssignmentAdmin
from apps.accounts.models import Company, CompanyMembership, ManagerAssignment, User
from apps.audit.models import AuditEvent
from apps.work_logs import approvals, assignments, lifecycle, services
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


def answers(monkeypatch, module, user, requests, lock="lock_wio_period"):
    """Send all requests at once, each held at its first lock until every one has arrived."""
    barrier = Barrier(len(requests), timeout=20)
    take_lock = getattr(module, lock)
    thread = local()

    def lock_together(**kwargs):
        if not getattr(thread, "released", False):
            thread.released = True
            barrier.wait()
        return take_lock(**kwargs)

    monkeypatch.setattr(module, lock, lock_together)
    clients = [Client() for _ in requests]
    for client in clients:
        client.force_login(user)

    def send(client, url, body):
        try:
            response = client.post(url, body, content_type="application/json")
            return response.status_code, response.json()
        finally:
            connection.close()

    with ThreadPoolExecutor(len(requests)) as pool:
        futures = [
            pool.submit(send, client, *request)
            for client, request in zip(clients, requests, strict=True)
        ]
        return [future.result(timeout=60) for future in futures]


def race(*args, **kwargs):
    return [status for status, _ in answers(*args, **kwargs)]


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


def test_overlapping_batches_in_opposite_order_decide_each_claim_once(monkeypatch, pair):
    employee, manager = pair
    records = [
        WorkInOfficeRecord.objects.create(
            employee=employee,
            work_date=timezone.localdate() - timedelta(days=offset),
            location_choice="in_office",
            review_state="pending",
            approval_owner_snapshot={"membership_id": manager.pk},
        )
        for offset in range(20)
    ]
    items = [{"id": record.pk, "version": 1} for record in records]

    replies = answers(
        monkeypatch,
        approvals,
        manager.user,
        [
            ("/api/v1/approvals/batch-approve/", {"items": order})
            for order in (items, items[::-1], items[10:] + items[:10])
        ],
    )

    assert [status for status, _ in replies] == [200, 200, 200]
    results = [result for _, body in replies for result in body["results"]]
    outcomes = sorted(result["status"] for result in results)
    assert outcomes == ["approved"] * 20 + ["changed"] * 40
    assert set(WorkInOfficeRecord.objects.values_list("review_state", "version")) == {
        ("approved", 2)
    }
    assert AuditEvent.objects.filter(event_type="work_logs.record_approved").count() == 20


def test_two_reassignments_at_once_keep_one_successor(monkeypatch, pair):
    employee, manager = pair
    company = employee.company
    others = [
        CompanyMembership.objects.create(
            user=User.objects.create_user(email=f"next-{number}@example.com"),
            company=company,
            role="manager",
        )
        for number in range(2)
    ]
    hr = CompanyMembership.objects.create(
        user=User.objects.create_user(email="hr@example.com"), company=company, role="hr_admin"
    )
    current = ManagerAssignment.objects.get()
    start = services.company_today(company) + timedelta(days=3)

    statuses = race(
        monkeypatch,
        assignments,
        hr.user,
        [
            (
                "/api/v1/manager-assignments/",
                {
                    "employee_membership_id": employee.pk,
                    "manager_membership_id": other.pk,
                    "effective_from": str(start),
                    "replaces": current.pk,
                },
            )
            for other in others
        ],
        lock="_lock_scope",
    )

    assert sorted(statuses) == [201, 409]
    current.refresh_from_db()
    assert current.effective_to == start - timedelta(days=1)
    successor = ManagerAssignment.objects.exclude(pk=current.pk).get()
    assert successor.manager == others[statuses.index(201)]


def test_admin_and_hr_page_change_one_assignment_without_deadlock(monkeypatch, pair):
    employee, manager = pair
    company = employee.company
    hr = CompanyMembership.objects.create(
        user=User.objects.create_user(email="hr@example.com", is_staff=True),
        company=company,
        role="hr_admin",
    )
    other = CompanyMembership.objects.create(
        user=User.objects.create_user(email="next@example.com"), company=company, role="manager"
    )
    current = ManagerAssignment.objects.get()
    today = services.company_today(company)
    admin_holds_employee, page_started = Event(), Event()
    audit, lock_scope = ManagerAssignmentAdmin._audit, assignments._lock_scope

    def slow_audit(*args, **kwargs):
        admin_holds_employee.set()
        assert page_started.wait(20)
        time.sleep(0.5)  # Lets the page reach the first lock it cannot get.
        return audit(*args, **kwargs)

    def late_lock(**kwargs):
        assert admin_holds_employee.wait(20)
        page_started.set()
        return lock_scope(**kwargs)

    monkeypatch.setattr(ManagerAssignmentAdmin, "_audit", slow_audit)
    monkeypatch.setattr(assignments, "_lock_scope", late_lock)

    def send(url, body, **options):
        client = Client()
        client.force_login(hr.user)
        try:
            return client.post(url, body, **options).status_code
        finally:
            connection.close()

    with ThreadPoolExecutor(2) as pool:
        in_admin = pool.submit(
            send,
            f"/admin/accounts/managerassignment/{current.pk}/change/",
            {
                "employee": employee.pk,
                "manager": manager.pk,
                "is_active": "on",
                "effective_from": str(current.effective_from),
                "effective_to": str(today + timedelta(days=30)),
            },
        )
        on_page = pool.submit(
            send,
            "/api/v1/manager-assignments/",
            {
                "employee_membership_id": employee.pk,
                "manager_membership_id": other.pk,
                "effective_from": str(today + timedelta(days=3)),
                "replaces": current.pk,
            },
            content_type="application/json",
        )
        assert (in_admin.result(timeout=60), on_page.result(timeout=60)) == (302, 201)
    current.refresh_from_db()
    assert current.effective_to == today + timedelta(days=2)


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


def test_expiring_claims_never_waits_for_membership_rows(pair):
    # Bulk admin actions lock memberships in another order, so waiting here could deadlock.
    employee, _ = pair
    today = timezone.localdate()
    period = FiscalPeriod.objects.create(
        company=employee.company, name="FY", start_date=today, end_date=today, state="active"
    )
    record = WorkInOfficeRecord.objects.create(
        employee=employee, work_date=today, location_choice="in_office", review_state="pending"
    )

    def expire():
        try:
            with transaction.atomic(), connection.cursor() as cursor:
                cursor.execute("SET LOCAL lock_timeout = '2s'")
                return approvals.expire_pending_for_period(period)
        finally:
            connection.close()

    with ThreadPoolExecutor(1) as pool, transaction.atomic():
        CompanyMembership.objects.select_for_update().get(pk=employee.pk)
        assert pool.submit(expire).result(timeout=20) == 1

    record.refresh_from_db()
    assert record.review_state == "expired_pending"
