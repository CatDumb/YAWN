import logging
import runpy
from datetime import timedelta
from io import StringIO
from pathlib import Path
from types import SimpleNamespace

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from pythonjsonlogger.json import JsonFormatter

from apps.accounts.models import Company, CompanyMembership, ManagerAssignment, User
from apps.audit.models import AuditEvent
from apps.work_logs import approvals
from apps.work_logs.models import FiscalPeriod, WorkInOfficeRecord
from apps.work_logs.services import (
    company_today,
    effective_manager,
    reverse_approved_record,
    save_record,
)

Role = CompanyMembership.Role
State = WorkInOfficeRecord.ReviewState
QUEUE = "/api/v1/approvals/"
BATCH = "/api/v1/approvals/batch-approve/"
HISTORY = "/api/v1/approvals/history/"
ASSIGNMENTS = "/api/v1/manager-assignments/"


def member(company, email, role=Role.EMPLOYEE, first="", last=""):
    user = User.objects.create_user(
        email=f"{email}@example.com", first_name=first, last_name=last, is_staff=role == "hr_admin"
    )
    return CompanyMembership.objects.create(user=user, company=company, role=role)


@pytest.fixture
def world(db):
    company = Company.objects.create(name="Yawn", slug="yawn")
    today = company_today(company)
    ada = member(company, "ada", first="Ada", last="Lovelace")
    percy = member(company, "percy", first="100%", last="Sure_Thing")
    manager = member(company, "manager", Role.MANAGER, "Max", "Manager")
    other = member(company, "other", Role.MANAGER, "Olga", "Other")
    hr = member(company, "hr", Role.HR_ADMIN, "Hana", "Resources")
    for employee in (ada, percy):
        ManagerAssignment.objects.create(
            employee=employee, manager=manager, effective_from=today - timedelta(days=60)
        )
    outside = Company.objects.create(name="Else", slug="else")
    return SimpleNamespace(
        company=company,
        today=today,
        ada=ada,
        percy=percy,
        manager=manager,
        other=other,
        hr=hr,
        foreign_employee=member(outside, "foreign"),
        foreign_manager=member(outside, "foreign-manager", Role.MANAGER),
        foreign_hr=member(outside, "foreign-hr", Role.HR_ADMIN),
    )


def claim(employee, owner, work_date, **fields):
    return WorkInOfficeRecord.objects.create(
        employee=employee,
        work_date=work_date,
        location_choice="in_office",
        review_state=State.PENDING,
        approval_owner_snapshot={"membership_id": owner.pk},
        submitted_at=timezone.now(),
        **fields,
    )


def ids(response):
    assert response.status_code == 200, response.content
    return {item["id"] for item in response.json()}


def post(client, url, body):
    return client.post(url, body, content_type="application/json")


def batch(client, *records):
    return post(client, BATCH, {"items": [{"id": r.pk, "version": r.version} for r in records]})


# Queue filters


def test_queue_filters_combine_and_stay_in_scope(world, client):
    old = world.today - timedelta(days=40)
    FiscalPeriod.objects.create(
        company=world.company,
        name="Old",
        start_date=old - timedelta(days=5),
        end_date=old + timedelta(days=5),
        state=FiscalPeriod.State.RECONCILIATION,
        reconciliation_cutoff=timezone.now() + timedelta(days=5),
    )
    recent = claim(world.ada, world.manager, world.today)
    reconciling = claim(world.ada, world.manager, old)
    percy = claim(world.percy, world.manager, old)
    claim(world.ada, world.other, world.today - timedelta(days=1))
    claim(world.manager, world.manager, world.today)
    client.force_login(world.manager.user)

    def queue(**params):
        return ids(client.get(QUEUE, params))

    assert queue() == {recent.pk, reconciling.pk, percy.pk}
    assert queue(search="ada love") == {recent.pk, reconciling.pk}
    assert queue(search="PERCY@example") == {percy.pk}
    assert queue(search="  ") == {recent.pk, reconciling.pk, percy.pk}
    assert queue(reconciliation_only="true") == {reconciling.pk, percy.pk}
    assert queue(start_date=str(old), end_date=str(old)) == {reconciling.pk, percy.pk}
    assert queue(start_date=str(old + timedelta(days=1))) == {recent.pk}
    assert queue(search="ada", end_date=str(old), reconciliation_only="true") == {reconciling.pk}
    assert queue(search="olga") == queue(search="max") == set()


@pytest.mark.parametrize(
    ("search", "matches"), [("%", True), ("0%", True), ("_", True), ("A%a", False), ("A_a", False)]
)
def test_search_treats_wildcards_as_text(world, client, search, matches):
    percy = claim(world.percy, world.manager, world.today)
    claim(world.ada, world.manager, world.today)
    client.force_login(world.manager.user)

    found = {percy.pk} if matches else set()
    assert ids(client.get(QUEUE, {"search": search})) == found


@pytest.mark.parametrize("search", ["nguyen", "NGUYỄN", "dang", "Đặng", "van dang"])
def test_search_ignores_vietnamese_accents_and_case(world, client, search):
    employee = member(world.company, "vn", first="Nguyễn Văn", last="Đặng")
    record = claim(employee, world.manager, world.today)
    claim(world.ada, world.manager, world.today)
    client.force_login(world.manager.user)

    assert ids(client.get(QUEUE, {"search": search})) == {record.pk}
    assert batch(client, record).status_code == 200
    assert len(client.get(HISTORY, {"search": search}).json()["results"]) == 1


def test_filters_survive_pagination_and_report_a_next_page(world, client):
    for offset in range(51):
        claim(world.ada, world.manager, world.today - timedelta(days=offset))
    claim(world.percy, world.manager, world.today)
    client.force_login(world.manager.user)

    first = client.get(QUEUE, {"search": "ada"})
    second = client.get(QUEUE, {"search": "ada", "page": 2})

    assert (len(first.json()), first["X-Has-Next"]) == (50, "true")
    assert (len(second.json()), second["X-Has-Next"]) == (1, "false")
    assert second.json()[0]["employee_name"] == "Ada Lovelace"


@pytest.mark.parametrize("url", [QUEUE, HISTORY])
def test_invalid_filters_are_refused(world, client, url):
    client.force_login(world.manager.user)

    reversed_range = client.get(url, {"start_date": "2026-07-02", "end_date": "2026-07-01"})
    assert reversed_range.status_code == 400
    assert "end_date" in reversed_range.json()
    assert client.get(url, {"start_date": "soon"}).status_code == 400
    assert client.get(url, {"search": "x" * 151}).status_code == 400
    assert client.get(url, {"page": 0}).status_code == 400


def test_search_text_stays_out_of_logs(world, client, caplog):
    client.force_login(world.manager.user)
    with caplog.at_level(logging.DEBUG, logger="wio"):
        client.get(QUEUE, {"search": "SENTINEL"})
        client.get(HISTORY, {"search": "SENTINEL"})
    logged = [value for entry in caplog.records for value in map(str, vars(entry).values())]
    assert any("request_completed" in value for value in logged)
    assert not any("SENTINEL" in value for value in logged)

    root = Path(__file__).resolve().parents[1]
    access_format = runpy.run_path(str(root / "gunicorn.conf.py"))["access_log_format"]
    # %(r)s, %(q)s and %(f)s are the request line, the query string and the referrer.
    assert not any(field in access_format for field in ("%(r)s", "%(q)s", "%(f)s"))
    drop = runpy.run_path(str(root / "config" / "settings" / "base.py"))["drop_query_string"]
    event = {"request": {"query_string": "search=SENTINEL", "method": "GET"}}
    assert drop(event, None) == {"request": {"method": "GET"}}
    assert drop({}, None) == {}


@pytest.mark.parametrize("url", [QUEUE, HISTORY])
def test_failed_searches_stay_out_of_the_real_log_output(world, client, monkeypatch, url):
    handler = next(
        handler
        for handler in logging.getLogger().handlers
        if isinstance(handler.formatter, JsonFormatter)
    )
    output = StringIO()
    monkeypatch.setattr(handler, "stream", output)

    client.force_login(world.manager.user)
    assert client.get(url, {"search": "SENTINEL", "page": 0}).status_code == 400
    client.force_login(world.ada.user)
    assert client.get(url, {"search": "SENTINEL"}).status_code == 403
    client.force_login(world.manager.user)
    client.raise_request_exception = False

    def fail(*args, **kwargs):
        raise OSError("down")

    monkeypatch.setattr(approvals, "fold_text", fail)
    assert client.get(url, {"search": "SENTINEL"}).status_code == 500

    logged = output.getvalue()
    for message in ("Bad Request", "Forbidden", "Internal Server Error"):
        assert message in logged
    assert "SENTINEL" not in logged


# Batch approval


def test_batch_reports_each_claim_and_saves_the_good_ones(world, client):
    day = iter(world.today - timedelta(days=offset) for offset in range(10))
    good = claim(world.ada, world.manager, next(day))
    stale = claim(world.ada, world.manager, next(day), version=3)
    decided = claim(world.ada, world.manager, next(day))
    WorkInOfficeRecord.objects.filter(pk=decided.pk).update(review_state=State.REJECTED)
    foreign = claim(world.ada, world.other, next(day))
    own = claim(world.manager, world.manager, next(day))
    last = claim(world.percy, world.manager, next(day))
    stale.version = 2
    client.force_login(world.manager.user)

    response = batch(client, last, foreign, stale, own, decided, good)

    assert response.status_code == 200
    results = response.json()["results"]
    assert [(item["id"], item["status"]) for item in results] == [
        (last.pk, "approved"),
        (foreign.pk, "refused"),
        (stale.pk, "changed"),
        (own.pk, "refused"),
        (decided.pk, "changed"),
        (good.pk, "approved"),
    ]
    assert results[0]["version"] == 2
    assert results[1]["detail"] == "Claim is unavailable or outside your assignment scope."
    approved = WorkInOfficeRecord.objects.filter(review_state=State.APPROVED)
    assert set(approved.values_list("pk", flat=True)) == {good.pk, last.pk}
    events = AuditEvent.objects.filter(event_type="work_logs.record_approved")
    assert {event.target_id for event in events} == {str(good.pk), str(last.pk)}


def test_batch_continues_after_an_unexpected_failure(world, client, monkeypatch, caplog):
    first = claim(world.ada, world.manager, world.today)
    second = claim(world.percy, world.manager, world.today)
    real_audit = approvals.audit_record

    def fail_once(*, record, **kwargs):
        if record.pk == first.pk:
            raise OSError("SECRET detail")
        real_audit(record=record, **kwargs)

    monkeypatch.setattr(approvals, "audit_record", fail_once)
    client.force_login(world.manager.user)

    results = batch(client, first, second).json()["results"]

    assert [item["status"] for item in results] == ["failed", "approved"]
    first.refresh_from_db()
    assert (first.review_state, first.version) == (State.PENDING, 1)
    assert "SECRET" not in caplog.text + str(results)


def test_batch_refuses_malformed_requests_without_changes(world, client):
    record = claim(world.ada, world.manager, world.today)
    client.force_login(world.manager.user)
    item = {"id": record.pk, "version": 1}

    for items in (
        [],
        [item, item],
        [{"id": record.pk}],
        [item, *({"id": 10_000 + number, "version": 1} for number in range(50))],
    ):
        assert post(client, BATCH, {"items": items}).status_code == 400
    record.refresh_from_db()
    assert record.review_state == State.PENDING


def test_batch_and_history_are_for_managers_only(world, client):
    record = claim(world.ada, world.manager, world.today)
    for user in (world.ada.user, world.hr.user):
        client.force_login(user)
        assert batch(client, record).status_code == 403
        assert client.get(HISTORY).status_code == 403
    client.force_login(world.foreign_manager.user)
    assert batch(client, record).json()["results"][0]["status"] == "refused"
    record.refresh_from_db()
    assert record.review_state == State.PENDING


# Decision history


def decide(client, record, action, **body):
    record.refresh_from_db()
    response = post(
        client, f"/api/v1/approvals/{record.pk}/{action}/", {"version": record.version, **body}
    )
    assert response.status_code == 200, response.content


def history(client, **params):
    response = client.get(HISTORY, params)
    assert response.status_code == 200, response.content
    return [
        (item["outcome"], item["ended_by"], item["reason"]) for item in response.json()["results"]
    ]


def test_history_keeps_decisions_after_undo_reversal_and_resubmission(world, client):
    record = save_record(employee=world.ada, work_date=world.today, location_choice="in_office")
    client.force_login(world.manager.user)
    decide(client, record, "approve")
    decide(client, record, "undo")
    decide(client, record, "reject", reason="No badge")
    record.refresh_from_db()
    save_record(
        employee=world.ada,
        work_date=world.today,
        location_choice="in_office",
        version=record.version,
        expected_record_id=record.pk,
        actor=world.ada.user,
    )
    decide(client, record, "approve")
    assert history(client)[0] == ("approved", None, "")
    record.refresh_from_db()
    reverse_approved_record(record=record, actor=world.hr.user, reason="PRIVATE HR reason")

    expected = [
        ("approved", "work_logs.approval_reversed_by_admin", ""),
        ("rejected", "work_logs.record_resubmitted", "No badge"),
        ("approved", "work_logs.approval_undone", ""),
    ]
    assert history(client) == expected
    assert history(client, outcome="rejected") == [expected[1]]
    assert {row["record_id"] for row in client.get(HISTORY).json()["results"]} == {record.pk}
    assert history(client, search="percy") == []
    assert history(client, end_date=str(world.today - timedelta(days=1))) == []
    assert history(client, reconciliation_only="true") == []
    assert "PRIVATE" not in client.get(HISTORY).content.decode()

    # Reassigned to another manager: my decisions stay mine, and the new owner sees none of them.
    WorkInOfficeRecord.objects.filter(pk=record.pk).update(
        approval_owner_snapshot={"membership_id": world.other.pk}
    )
    assert history(client) == expected
    # Evidence and endorsements follow the current owner, so the claim is no longer linked.
    assert {row["record_id"] for row in client.get(HISTORY).json()["results"]} == {None}
    client.force_login(world.other.user)
    assert history(client) == []
    decide(client, record, "approve")
    client.force_login(world.manager.user)
    assert history(client) == expected


def test_history_pages_without_per_row_queries_or_private_notes(world, client):
    records = [
        claim(
            world.ada, world.manager, world.today - timedelta(days=offset), note="PRIVATE_SENTINEL"
        )
        for offset in range(51)
    ]
    client.force_login(world.manager.user)
    assert batch(client, *records[:50]).status_code == 200
    assert batch(client, records[50]).status_code == 200

    with CaptureQueriesContext(connection) as queries:
        first = client.get(HISTORY)
    second = client.get(HISTORY, {"page": first.json()["next_page"]})

    assert len(queries) <= 10
    assert len(first.json()["results"]) == 50
    assert first.json()["results"][0]["work_date"] == str(records[50].work_date)
    assert len(second.json()["results"]) == 1
    assert second.json()["next_page"] is None
    assert "PRIVATE_SENTINEL" not in first.content.decode()


# Manager assignments


def assign(client, employee, manager, effective_from, replaces=None):
    return post(
        client,
        ASSIGNMENTS,
        {
            "employee_membership_id": employee.pk,
            "manager_membership_id": manager.pk,
            "effective_from": str(effective_from),
            "replaces": replaces and replaces.pk,
        },
    )


def test_assignments_list_puts_people_without_a_manager_first(world, client):
    tomorrow = world.today + timedelta(days=1)
    ManagerAssignment.objects.create(
        employee=world.hr, manager=world.other, effective_from=tomorrow
    )
    inactive = member(world.company, "gone")
    CompanyMembership.objects.filter(pk=inactive.pk).update(is_active=False)
    client.force_login(world.hr.user)

    body = client.get(ASSIGNMENTS).json()

    assert body["company_date"] == str(world.today)
    assert body["without_manager_count"] == 3
    assert [(row["name"], row["has_manager"]) for row in body["results"]] == [
        ("Hana Resources", False),
        ("Max Manager", False),
        ("Olga Other", False),
        ("100% Sure_Thing", True),
        ("Ada Lovelace", True),
    ]
    assert body["results"][0]["current"] is None
    assert body["results"][0]["upcoming"][0]["manager_name"] == "Olga Other"
    assert body["results"][4]["current"]["manager_name"] == "Max Manager"

    CompanyMembership.objects.filter(pk=world.manager.pk).update(role=Role.EMPLOYEE)
    ada = next(
        row
        for row in client.get(ASSIGNMENTS).json()["results"]
        if row["employee_membership_id"] == world.ada.pk
    )
    assert ada["has_manager"] is False
    assert ada["current"]["manager_available"] is False


def test_assignments_list_pages_without_per_row_queries(world, client):
    for number in range(50):
        employee = member(world.company, f"person-{number}")
        ManagerAssignment.objects.create(
            employee=employee, manager=world.manager, effective_from=world.today
        )
    client.force_login(world.hr.user)
    with CaptureQueriesContext(connection) as queries:
        first = client.get(ASSIGNMENTS).json()
    assert len(queries) <= 10
    assert (len(first["results"]), first["next_page"]) == (50, 2)
    second = client.get(ASSIGNMENTS, {"page": 2}).json()
    assert (len(second["results"]), second["next_page"]) == (5, None)


def test_first_manager_can_start_today(world, client):
    client.force_login(world.hr.user)

    created = assign(client, world.other, world.manager, world.today)

    assert created.status_code == 201, created.content
    assert effective_manager(world.other, world.today).manager == world.manager
    event = AuditEvent.objects.get(event_type="accounts.manager_assigned")
    assert event.actor == world.hr.user
    assert event.target_id == str(created.json()["id"])
    assert event.metadata == {
        "company_id": world.company.pk,
        "employee_id": world.other.pk,
        "manager_id": world.manager.pk,
        "effective_from": str(world.today),
        "effective_to": None,
    }


def test_reassignment_ends_the_current_manager_and_leaves_pending_claims(world, client):
    record = save_record(employee=world.ada, work_date=world.today, location_choice="in_office")
    current = world.ada.manager_assignments.get()
    start = world.today + timedelta(days=5)
    client.force_login(world.hr.user)

    assert assign(client, world.ada, world.other, world.today, current).status_code == 400
    assert assign(client, world.ada, world.manager, start, current).status_code == 400
    assert not AuditEvent.objects.filter(event_type__startswith="accounts.manager").exists()
    assert assign(client, world.ada, world.other, start, current).status_code == 201

    current.refresh_from_db()
    assert current.effective_to == start - timedelta(days=1)
    assert effective_manager(world.ada, current.effective_to).manager == world.manager
    assert effective_manager(world.ada, start).manager == world.other
    ended = AuditEvent.objects.get(event_type="accounts.manager_assignment_ended")
    assert ended.metadata["previous_effective_to"] is None
    assert ended.metadata["effective_to"] == str(current.effective_to)
    owner = record.approval_owner_snapshot
    record.refresh_from_db()
    assert (record.approval_owner_snapshot, record.version) == (owner, 1)


def test_reassignment_is_all_or_nothing(world, client, monkeypatch):
    current = world.ada.manager_assignments.get()

    def fail(*args, **kwargs):
        raise OSError("down")

    monkeypatch.setattr(ManagerAssignment.objects, "create", fail)
    client.force_login(world.hr.user)
    response = assign(client, world.ada, world.other, world.today + timedelta(days=1), current)

    assert response.status_code == 503
    current.refresh_from_db()
    assert current.effective_to is None
    assert not AuditEvent.objects.filter(event_type__startswith="accounts.manager").exists()


def test_stale_or_conflicting_assignment_changes_are_refused(world, client):
    current = world.ada.manager_assignments.get()
    start = world.today + timedelta(days=5)
    client.force_login(world.hr.user)
    upcoming_id = assign(client, world.ada, world.other, start, current).json()["id"]

    # A second HR user still sees only the original assignment.
    stale = assign(client, world.ada, world.other, start + timedelta(days=5), current)
    before = assign(client, world.ada, world.other, start - timedelta(days=2), current)
    past = assign(client, world.other, world.manager, world.today - timedelta(days=1))
    stale_end = post(
        client,
        f"{ASSIGNMENTS}{current.pk}/end/",
        {"effective_to": str(world.today), "previous_effective_to": None},
    )

    assert [r.status_code for r in (stale, before, past, stale_end)] == [409, 400, 400, 409]
    assert before.json()["detail"] == "A later assignment already exists. Cancel it first."
    assert list(world.ada.manager_assignments.order_by("pk").values_list("pk", flat=True)) == [
        current.pk,
        upcoming_id,
    ]


def test_current_assignment_ends_and_upcoming_one_is_cancelled(world, client):
    current = world.ada.manager_assignments.get()
    start = world.today + timedelta(days=5)
    client.force_login(world.hr.user)
    upcoming_id = assign(client, world.ada, world.other, start, current).json()["id"]

    assert client.delete(f"{ASSIGNMENTS}{current.pk}/").status_code == 400
    assert client.delete(f"{ASSIGNMENTS}{upcoming_id}/").status_code == 204
    assert client.delete(f"{ASSIGNMENTS}{upcoming_id}/").status_code == 404
    cancelled = AuditEvent.objects.get(event_type="accounts.manager_assignment_cancelled")
    assert cancelled.target_id == str(upcoming_id)

    end_url = f"{ASSIGNMENTS}{current.pk}/end/"
    previous = str(start - timedelta(days=1))
    yesterday = {
        "effective_to": str(world.today - timedelta(days=1)),
        "previous_effective_to": previous,
    }
    assert post(client, end_url, yesterday).status_code == 400
    ended = post(
        client, end_url, {"effective_to": str(world.today), "previous_effective_to": previous}
    )
    assert ended.status_code == 200, ended.content
    assert ended.json()["effective_to"] == str(world.today)
    assert effective_manager(world.ada, world.today + timedelta(days=1)) is None


@pytest.mark.parametrize(
    "change",
    [
        {"is_active": False},
        {"role": Role.EMPLOYEE},
    ],
    ids=["deactivated", "demoted"],
)
def test_assignment_to_an_unavailable_manager_can_end_or_be_replaced(world, client, change):
    CompanyMembership.objects.filter(pk=world.manager.pk).update(**change)
    tomorrow = world.today + timedelta(days=1)
    client.force_login(world.hr.user)

    assert assign(client, world.hr, world.manager, world.today).status_code == 400
    replaced = assign(client, world.ada, world.other, tomorrow, world.ada.manager_assignments.get())
    ended = post(
        client,
        f"{ASSIGNMENTS}{world.percy.manager_assignments.get().pk}/end/",
        {"effective_to": str(world.today), "previous_effective_to": None},
    )

    assert (replaced.status_code, ended.status_code) == (201, 200)


def test_assignments_are_hr_only_and_company_scoped(world, client):
    current = world.ada.manager_assignments.get()
    end = {"effective_to": str(world.today), "previous_effective_to": None}
    for user in (world.ada.user, world.manager.user):
        client.force_login(user)
        assert client.get(ASSIGNMENTS).status_code == 403
        assert assign(client, world.other, world.manager, world.today).status_code == 403
        assert client.delete(f"{ASSIGNMENTS}{current.pk}/").status_code == 403
        assert post(client, f"{ASSIGNMENTS}{current.pk}/end/", end).status_code == 403

    client.force_login(world.foreign_hr.user)
    listed = {row["name"] for row in client.get(ASSIGNMENTS).json()["results"]}
    assert "Ada Lovelace" not in listed
    assert assign(client, world.ada, world.foreign_manager, world.today).status_code == 404
    assert (
        assign(client, world.foreign_employee, world.manager, world.today).json()["detail"]
        == "Choose an active manager in the same company."
    )
    assert client.delete(f"{ASSIGNMENTS}{current.pk}/").status_code == 404
    assert post(client, f"{ASSIGNMENTS}{current.pk}/end/", end).status_code == 404

    client.force_login(world.hr.user)
    assert assign(client, world.manager, world.manager, world.today).status_code == 400
    current.refresh_from_db()
    assert current.effective_to is None
