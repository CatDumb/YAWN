"""Endorsements: who may tag, who sees what, and that the claim itself never moves."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal
from threading import Barrier

import pytest
from django.db import connection
from django.forms.models import model_to_dict
from django.test import Client
from django.utils import timezone

from apps.accounts.models import Company, CompanyMembership, ManagerAssignment, User
from apps.audit.models import AuditEvent
from apps.endorsements import services as endorsements
from apps.endorsements.models import Endorsement
from apps.work_logs import approvals
from apps.work_logs import services as work_logs
from apps.work_logs.finalization import run_finalization
from apps.work_logs.models import (
    BaseLocation,
    FiscalPeriod,
    ProjectStatusRule,
    WorkInOfficeRecord,
)
from apps.work_logs.reports import report_for

NOTE = "Private badge note"
REASON = "Private rejection reason"
TODAY = timezone.localdate


def member(company, email, first="", last="", role="employee", **fields):
    user = User.objects.create_user(email=email, first_name=first, last_name=last)
    return CompanyMembership.objects.create(user=user, company=company, role=role, **fields)


@pytest.fixture
def team(db):
    company = Company.objects.create(name="Yawn", slug="yawn")

    class Team:
        owner = member(company, "owner@example.com", "Olive", "Owner")
        colleague = member(company, "colleague@example.com", "Cora", "Colleague")
        manager = member(company, "manager@example.com", "Mai", "Manager", "manager")
        hr = member(company, "hr@example.com", "Hana", "Human", "hr_admin")

    Team.company = company
    ManagerAssignment.objects.create(
        manager=Team.manager, employee=Team.owner, effective_from=TODAY()
    )
    return Team


@pytest.fixture
def period(team):
    today = TODAY()
    for status in ProjectStatusRule.AssignmentStatus.values:
        ProjectStatusRule.objects.create(
            company=team.company,
            assignment_status=status,
            expected_fraction=Decimal("0.5"),
            effective_from=today - timedelta(days=60),
        )
    return FiscalPeriod.objects.create(
        company=team.company,
        name="Now",
        start_date=today - timedelta(days=5),
        end_date=today + timedelta(days=5),
        state=FiscalPeriod.State.ACTIVE,
    )


def pass_cutoff(period):
    FiscalPeriod.objects.filter(pk=period.pk).update(
        end_date=TODAY(), reconciliation_cutoff=timezone.now() - timedelta(seconds=1)
    )


def as_user(membership):
    client = Client()
    client.force_login(membership.user)
    return client


def save(owner, record=None, location="in_office", **fields):
    if record:
        record.refresh_from_db()
        fields |= {"version": record.version, "expected_record_id": record.pk}
    return work_logs.save_record(
        employee=owner,
        work_date=TODAY(),
        location_choice=location,
        note=NOTE if location == "in_office" else "",
        **fields,
    )


def tag(owner, record, *colleagues):
    return as_user(owner).post(
        f"/api/v1/work-in-office/{record.pk}/endorsements/",
        {"colleague_ids": [colleague.pk for colleague in colleagues]},
        content_type="application/json",
    )


def requests_of(membership):
    response = as_user(membership).get("/api/v1/endorsements/")
    assert response.status_code == 200
    return response.json()["results"]


def count_of(membership):
    return as_user(membership).get("/api/v1/endorsements/count/").json()["count"]


def answer(membership, endorsement_id, action):
    return as_user(membership).post(f"/api/v1/endorsements/{endorsement_id}/{action}/")


def reject(team, record):
    record.refresh_from_db()
    return approvals.reject_scoped_record(
        manager=team.manager, record_id=record.pk, version=record.version, reason=REASON
    )


def test_endorsement_never_changes_the_record_or_the_report(team, period):
    record = save(team.owner)

    def snapshot():
        record.refresh_from_db()
        report = report_for(
            employee=team.owner, start_date=period.start_date, end_date=period.end_date
        )
        return model_to_dict(record), record.updated_at, report

    before = snapshot()
    assert tag(team.owner, record, team.colleague, team.hr).status_code == 200
    endorsement = Endorsement.objects.get(colleague=team.colleague)
    for action in ("endorse", "withdraw", "endorse"):
        assert answer(team.colleague, endorsement.pk, action).status_code == 204
        assert snapshot() == before
    other = Endorsement.objects.get(colleague=team.hr)
    url = f"/api/v1/work-in-office/{record.pk}/endorsements/{other.pk}/"
    assert as_user(team.owner).delete(url).status_code == 204
    assert snapshot() == before
    assert record.review_state == "pending"


def test_colleague_sees_only_name_date_and_location_and_only_after_submission(team):
    record = save(team.owner, save_as_draft=True)
    assert tag(team.owner, record, team.colleague).status_code == 200
    endorsement = Endorsement.objects.get()

    assert requests_of(team.colleague) == []
    assert count_of(team.colleague) == 0
    assert answer(team.colleague, endorsement.pk, "endorse").status_code == 404

    save(team.owner, record)
    expected = {
        "id": endorsement.pk,
        "owner_name": "Olive Owner",
        "work_date": str(TODAY()),
        "location_choice": "in_office",
        "state": "requested",
        "can_answer": True,
    }
    assert requests_of(team.colleague) == [expected]
    assert count_of(team.colleague) == 1

    # A decision by the manager must not show in any way.
    reject(team, record)
    assert requests_of(team.colleague) == [expected]
    save(team.owner, record)
    record.refresh_from_db()
    approvals.approve_record(manager=team.manager, record_id=record.pk, version=record.version)
    assert requests_of(team.colleague) == [expected]

    for path in (
        f"/api/v1/work-in-office/{record.pk}/",
        f"/api/v1/work-in-office/{record.pk}/timeline/",
        f"/api/v1/work-in-office/{record.pk}/endorsements/",
    ):
        assert as_user(team.colleague).get(path).status_code == 404
    claim = f"/api/v1/endorsements/claims/{record.pk}/"
    assert as_user(team.colleague).get(claim).status_code == 403


def test_a_tag_left_behind_by_a_direct_write_stays_hidden(team):
    record = save(team.owner)
    tag(team.owner, record, team.colleague)
    records = WorkInOfficeRecord.objects.filter(pk=record.pk)

    records.update(location_choice="not_in_office")
    assert requests_of(team.colleague) == []
    records.update(location_choice="in_office")
    assert len(requests_of(team.colleague)) == 1
    other = Company.objects.create(name="Other", slug="other")
    CompanyMembership.objects.filter(pk=team.owner.pk).update(company=other)
    assert requests_of(team.colleague) == []


def test_owner_without_a_name_is_not_shown_by_email(team):
    team.owner.user.first_name = team.owner.user.last_name = ""
    team.owner.user.save()
    tag(team.owner, save(team.owner), team.colleague)

    assert requests_of(team.colleague)[0]["owner_name"] == ""


def test_colleague_answers_until_the_period_closes(team, period):
    record = save(team.owner)
    tag(team.owner, record, team.colleague)
    endorsement = Endorsement.objects.get()
    events = AuditEvent.objects.filter(target_type="endorsements.Endorsement").order_by("pk")

    for action, state in (
        ("endorse", "endorsed"),
        ("endorse", "endorsed"),
        ("withdraw", "withdrawn"),
        ("endorse", "endorsed"),
    ):
        assert answer(team.colleague, endorsement.pk, action).status_code == 204
        endorsement.refresh_from_db()
        assert endorsement.state == state
    assert [event.event_type for event in events] == [
        "endorsements.requested",
        "endorsements.endorsed",
        "endorsements.withdrawn",
        "endorsements.endorsed",
    ]
    assert count_of(team.colleague) == 0

    pass_cutoff(period)
    assert requests_of(team.colleague)[0]["can_answer"] is False
    response = answer(team.colleague, endorsement.pk, "withdraw")
    assert response.status_code == 400
    run_finalization(period.pk)
    record.refresh_from_db()
    assert record.review_state == "expired_pending"
    assert answer(team.colleague, endorsement.pk, "withdraw").status_code == 400
    assert requests_of(team.colleague)[0]["state"] == "endorsed"
    owner_view = as_user(team.owner).get(f"/api/v1/work-in-office/{record.pk}/endorsements/")
    assert owner_view.json()["can_tag"] is False

    work_logs.reopen_fiscal_periods(
        period_ids=[period.pk], actor=team.hr.user, reason="Late correction"
    )
    assert requests_of(team.colleague)[0]["can_answer"] is True
    assert answer(team.colleague, endorsement.pk, "withdraw").status_code == 204


def test_unanswered_request_leaves_the_count_when_the_period_closes(team, period):
    tag(team.owner, save(team.owner), team.colleague)
    assert count_of(team.colleague) == 1
    pass_cutoff(period)
    assert count_of(team.colleague) == 0
    record = WorkInOfficeRecord.objects.get()
    assert tag(team.owner, record, team.hr).status_code == 400
    url = f"/api/v1/work-in-office/{record.pk}/endorsements/{Endorsement.objects.get().pk}/"
    assert as_user(team.owner).delete(url).status_code == 400


def test_a_period_finalized_again_is_closed_again(team, period):
    record = save(team.owner)
    tag(team.owner, record, team.colleague)
    endorsement = Endorsement.objects.get()
    pass_cutoff(period)
    run_finalization(period.pk)
    work_logs.reopen_fiscal_periods(
        period_ids=[period.pk], actor=team.hr.user, reason="Late correction"
    )
    assert count_of(team.colleague) == 1
    run_finalization(period.pk)

    period.refresh_from_db()
    assert period.state == "final"
    assert period.reopened_at is not None
    assert count_of(team.colleague) == 0
    assert requests_of(team.colleague)[0]["can_answer"] is False
    assert answer(team.colleague, endorsement.pk, "endorse").status_code == 400


def test_owner_controls_close_with_the_period(team, period):
    record = save(team.owner)
    tag(team.owner, record, team.colleague)
    url = f"/api/v1/work-in-office/{record.pk}/endorsements/"

    def controls():
        body = as_user(team.owner).get(url).json()
        return body["can_tag"], body["results"][0]["can_remove"]

    assert controls() == (True, True)
    pass_cutoff(period)
    record.refresh_from_db()
    assert record.review_state == "pending"
    assert controls() == (False, False)


def test_a_closed_period_of_another_company_changes_nothing(team, period):
    other = Company.objects.create(name="Other", slug="other")
    FiscalPeriod.objects.create(
        company=other,
        name="Closed",
        start_date=period.start_date,
        end_date=period.end_date,
        state=FiscalPeriod.State.FINAL,
    )
    record = save(team.owner)
    body = tag(team.owner, record, team.colleague).json()

    assert (body["can_tag"], body["results"][0]["can_remove"]) == (True, True)
    assert count_of(team.colleague) == 1
    assert requests_of(team.colleague)[0]["can_answer"] is True


@pytest.mark.parametrize("action", ["tag", "remove", "answer"])
def test_actor_deactivated_after_the_first_check_changes_nothing(team, monkeypatch, action):
    record = save(team.owner)
    tag(team.owner, record, team.colleague)
    endorsement = Endorsement.objects.get()
    actor = team.colleague if action == "answer" else team.owner
    url = f"/api/v1/work-in-office/{record.pk}/endorsements/{endorsement.pk}/"

    def deactivate_first(**kwargs):
        CompanyMembership.objects.filter(pk=actor.pk).update(is_active=False)
        return work_logs.lock_wio_period(**kwargs)

    monkeypatch.setattr(endorsements, "lock_wio_period", deactivate_first)
    response = {
        "tag": lambda: tag(team.owner, record, team.hr),
        "remove": lambda: as_user(team.owner).delete(url),
        "answer": lambda: answer(team.colleague, endorsement.pk, "endorse"),
    }[action]()

    assert response.status_code == 400
    assert response.json()["detail"] == "An active company membership is required."
    assert list(Endorsement.objects.values_list("pk", "state")) == [(endorsement.pk, "requested")]
    assert AuditEvent.objects.filter(event_type__startswith="endorsements.").count() == 1


def test_colleague_may_decline_a_request(team):
    tag(team.owner, save(team.owner), team.colleague)
    endorsement = Endorsement.objects.get()
    assert answer(team.colleague, endorsement.pk, "withdraw").status_code == 204
    assert count_of(team.colleague) == 0


def test_tags_go_when_the_record_is_deleted_or_leaves_the_office(team):
    record = save(team.owner, save_as_draft=True)
    tag(team.owner, record, team.colleague)
    save(team.owner, record, location=None, delete_draft=True)
    assert not Endorsement.objects.exists()

    record = save(team.owner)
    tag(team.owner, record, team.colleague, team.hr)
    endorsement = Endorsement.objects.get(colleague=team.colleague)
    answer(team.colleague, endorsement.pk, "endorse")
    reject(team, record)
    save(team.owner, record, location="not_in_office")

    assert not Endorsement.objects.exists()
    assert requests_of(team.colleague) == []
    assert answer(team.colleague, endorsement.pk, "withdraw").status_code == 404
    removed = AuditEvent.objects.filter(event_type="endorsements.removed").order_by("pk")
    assert [event.metadata["cause"] for event in removed] == [
        "draft_deleted",
        "not_in_office",
        "not_in_office",
    ]
    assert removed[1].metadata["from_state"] == "endorsed"


def test_tags_survive_a_correction_that_stays_in_the_office(team):
    record = save(team.owner)
    tag(team.owner, record, team.colleague)
    endorsement = Endorsement.objects.get()
    answer(team.colleague, endorsement.pk, "endorse")
    reject(team, record)
    assert tag(team.owner, record, team.hr).status_code == 200
    save(team.owner, record)

    endorsement.refresh_from_db()
    assert endorsement.state == "endorsed"
    assert Endorsement.objects.count() == 2


@pytest.mark.parametrize("state", ["approved", "not_required"])
def test_tagging_is_refused_on_closed_or_not_in_office_records(team, state):
    record = save(team.owner, location="in_office" if state == "approved" else "not_in_office")
    if state == "approved":
        approvals.approve_record(manager=team.manager, record_id=record.pk, version=record.version)
    assert tag(team.owner, record, team.colleague).status_code == 400
    assert not Endorsement.objects.exists()


def test_tag_rules_are_all_or_nothing(team):
    outsider = member(Company.objects.create(name="Other", slug="other"), "x@other.test", "Xi", "X")
    inactive = member(team.company, "gone@example.com", "Gone", "Person", is_active=False)
    disabled = member(team.company, "off@example.com", "Off", "Person")
    disabled.user.is_active = False
    disabled.user.save()
    record = save(team.owner)

    messages = set()
    for person in (outsider, inactive, disabled):
        response = tag(team.owner, record, team.colleague, person)
        assert response.status_code == 400
        messages.add(response.json()["detail"])
    assert messages == {"Choose active colleagues from your company."}
    assert tag(team.owner, record, team.owner).json()["detail"] == "You cannot tag yourself."
    assert not Endorsement.objects.exists()

    people = [member(team.company, f"p{n}@example.com", "P", str(n)) for n in range(6)]
    assert tag(team.owner, record, *people).status_code == 400
    assert tag(team.owner, record, *people[:4]).status_code == 200
    assert tag(team.owner, record, *people[4:]).status_code == 400
    # Repeating a tag is harmless and does not use a place.
    body = tag(team.owner, record, *people[:5]).json()
    assert len(body["results"]) == 5
    assert body["can_tag"] is False


def test_only_the_owner_tags_and_removes_and_only_before_an_answer(team):
    record = save(team.owner)
    for person in (team.colleague, team.manager, team.hr):
        assert tag(person, record, team.colleague).status_code == 404
    tag(team.owner, record, team.colleague)
    endorsement = Endorsement.objects.get()
    url = f"/api/v1/work-in-office/{record.pk}/endorsements/{endorsement.pk}/"
    assert as_user(team.colleague).delete(url).status_code == 404
    for person in (team.owner, team.manager, team.hr):
        assert answer(person, endorsement.pk, "endorse").status_code == 404

    answer(team.colleague, endorsement.pk, "endorse")
    assert as_user(team.owner).delete(url).status_code == 409
    answer(team.colleague, endorsement.pk, "withdraw")
    assert as_user(team.owner).delete(url).status_code == 409
    assert Endorsement.objects.exists()


def test_owner_and_owning_manager_see_names_states_and_history(team):
    record = save(team.owner)
    tag(team.owner, record, team.colleague)
    endorsement = Endorsement.objects.get()
    answer(team.colleague, endorsement.pk, "endorse")
    answer(team.colleague, endorsement.pk, "withdraw")

    claim_url = f"/api/v1/endorsements/claims/{record.pk}/"
    [row] = as_user(team.manager).get(claim_url).json()
    assert set(row) == {"id", "colleague_name", "state", "history"}
    assert (row["colleague_name"], row["state"]) == ("Cora Colleague", "withdrawn")
    assert [step["state"] for step in row["history"]] == ["requested", "endorsed", "withdrawn"]
    assert all(set(step) == {"state", "at"} for step in row["history"])

    owner_url = f"/api/v1/work-in-office/{record.pk}/endorsements/"
    body = as_user(team.owner).get(owner_url).json()
    assert body["can_tag"] is True
    assert body["results"] == [{**row, "colleague_id": team.colleague.pk, "can_remove": False}]

    other_manager = member(team.company, "m2@example.com", "Other", "Boss", "manager")
    assert as_user(other_manager).get(claim_url).status_code == 404
    assert as_user(team.hr).get(claim_url).status_code == 403
    assert as_user(team.hr).get(owner_url).status_code == 404
    foreign = Company.objects.create(name="Other", slug="other")
    outsider = member(foreign, "m@other.test", "Out", "Sider", "manager")
    assert as_user(outsider).get(claim_url).status_code == 404

    approvals.assign_pending_record(
        hr=team.hr, record_id=record.pk, manager_id=other_manager.pk, version=1, reason="Cover"
    )
    assert as_user(team.manager).get(claim_url).status_code == 404
    assert as_user(other_manager).get(claim_url).status_code == 200


def test_audit_events_stay_off_the_record_timeline_and_hold_no_private_text(team):
    record = save(team.owner)
    tag(team.owner, record, team.colleague)
    answer(team.colleague, Endorsement.objects.get().pk, "endorse")

    timeline = as_user(team.owner).get(f"/api/v1/work-in-office/{record.pk}/").json()
    assert [event["event_type"] for event in timeline["audit_timeline"]] == [
        "work_logs.record_submitted"
    ]
    events = AuditEvent.objects.filter(event_type__startswith="endorsements.")
    assert events.count() == 2
    for event in events:
        assert set(event.metadata) == {
            "record_id",
            "work_date",
            "colleague_membership_id",
            "actor_role",
            "actor_company_id",
            "from_state",
            "to_state",
        }
        assert NOTE not in str(event.metadata)
        assert "Cora" not in str(event.metadata)
        assert "@" not in str(event.metadata)


def test_deactivated_people(team):
    record = save(team.owner)
    tag(team.owner, record, team.colleague, team.hr)
    endorsement = Endorsement.objects.get(colleague=team.colleague)
    answer(team.colleague, endorsement.pk, "endorse")

    team.colleague.is_active = False
    team.colleague.save()
    assert as_user(team.colleague).get("/api/v1/endorsements/").status_code == 403
    assert answer(team.colleague, endorsement.pk, "withdraw").status_code == 403
    rows = as_user(team.manager).get(f"/api/v1/endorsements/claims/{record.pk}/").json()
    assert [row["state"] for row in rows] == ["endorsed", "requested"]

    # A colleague can still answer for, or take back, a claim whose owner has left.
    team.owner.is_active = False
    team.owner.save()
    pending = Endorsement.objects.get(colleague=team.hr)
    assert count_of(team.hr) == 1
    assert answer(team.hr, pending.pk, "endorse").status_code == 204


def search(membership, query):
    return as_user(membership).get("/api/v1/endorsements/colleagues/", {"q": query})


def test_search_is_scoped_capped_and_hides_email(team):
    member(Company.objects.create(name="Other", slug="other"), "x@other.test", "Cora", "Outside")
    member(team.company, "gone@example.com", "Cora", "Gone", is_active=False)
    [row] = search(team.owner, "cora").json()
    assert row == {
        "id": team.colleague.pk,
        "name": "Cora Colleague",
        "location": None,
        "email_ending": None,
    }
    # Family name first works, email addresses do not match, and nobody finds themselves.
    assert search(team.owner, "Colleague Cora").json() == [row]
    assert search(team.owner, "example.com").json() == []
    assert search(team.owner, "Olive").json() == []

    for number in range(12):
        member(team.company, f"many{number}@example.com", "Many", f"Person {number}")
    assert len(search(team.owner, "Many").json()) == 10


@pytest.mark.parametrize("query", ["nguyen", "NGUYỄN", "dang nguyen", "Đặng", "ng\u0302uyen"])
def test_search_ignores_accents_and_case(team, query):
    member(team.company, "vn@example.com", "Nguyễn Thị", "Đặng")
    assert [row["name"] for row in search(team.owner, query).json()] == ["Nguyễn Thị Đặng"]


@pytest.mark.parametrize(
    "query", ["", "c", " c ", "c o", "a a a", "co\x00", "c\u0301", "\u0301\u0302"]
)
def test_search_needs_two_characters_in_a_word(team, query):
    assert search(team.owner, query).status_code == 400


@pytest.mark.parametrize("query", ["%%", "__", "C%a", "C__a", "\\\\"])
def test_search_treats_wildcards_as_text(team, query):
    assert search(team.owner, query).json() == []


def test_people_with_one_name_get_the_least_revealing_hint(team):
    hanoi, hue = (
        BaseLocation.objects.create(company=team.company, name=name, code=name.lower())
        for name in ("Hanoi", "Hue")
    )
    member(team.company, "minh.nguyen@example.com", "Minh", "Nguyen", base_location=hanoi)
    member(team.company, "minh.nguyen2@example.com", "Minh", "Nguyen", base_location=hanoi)
    member(team.company, "minh3@example.com", "minh", "nguyen", base_location=hue)
    member(team.company, "minhtran@example.com", "Minh", "Tran", base_location=hue)

    rows = search(team.owner, "minh").json()
    assert [(row["location"], row["email_ending"]) for row in rows] == [
        ("Hanoi", "yen"),
        ("Hanoi", "en2"),
        ("Hue", None),
        (None, None),
    ]


def test_request_list_pages_and_puts_unanswered_first(team, monkeypatch):
    monkeypatch.setattr("apps.endorsements.views.PAGE_SIZE", 2)
    for number in range(3):
        owner = member(team.company, f"o{number}@example.com", "Owner", str(number))
        tag(owner, save(owner), team.colleague)
    newest = Endorsement.objects.order_by("-pk").first()
    answer(team.colleague, newest.pk, "endorse")

    first = as_user(team.colleague).get("/api/v1/endorsements/").json()
    assert [row["state"] for row in first["results"]] == ["requested", "requested"]
    assert first["next_page"] == 2
    second = as_user(team.colleague).get("/api/v1/endorsements/?page=2").json()
    assert [row["id"] for row in second["results"]] == [newest.pk]
    assert second["next_page"] is None
    assert as_user(team.colleague).get("/api/v1/endorsements/?page=0").status_code == 400


@pytest.mark.parametrize(
    ("role", "path"),
    [
        ("colleague", "endorsements/"),
        ("owner", "work-in-office/{pk}/timeline/"),
        ("manager", "approvals/"),
        ("manager", "approvals/{pk}/timeline/"),
        ("hr", "approvals/ownership/"),
        ("hr", "approvals/pending-assignment/"),
    ],
)
def test_page_numbers_have_an_upper_bound(team, role, path):
    url = "/api/v1/" + path.format(pk=save(team.owner).pk)
    client = as_user(getattr(team, role))
    assert client.get(url, {"page": 100_000}).status_code == 200
    for page in (100_001, 10**20):
        response = client.get(url, {"page": page})
        assert response.status_code == 400
        assert response.json() == {"detail": "page must be a positive integer."}


def test_unexpected_failure_is_a_safe_503(team, monkeypatch, caplog):
    record = save(team.owner)

    def explode(**kwargs):
        raise OSError("Cora Colleague")

    monkeypatch.setattr(endorsements, "lock_wio_period", explode)
    response = tag(team.owner, record, team.colleague)
    assert response.status_code == 503
    assert "Cora" not in response.content.decode() + caplog.text


# Two real transactions at once. SQLite ignores row locks, so these need PostgreSQL.
needs_postgres = pytest.mark.skipif(
    connection.vendor != "postgresql", reason="Set TEST_DATABASE_URL to a PostgreSQL server."
)


def race(monkeypatch, *calls):
    """Run every call at once, each held at its first lock until all have arrived."""
    barrier = Barrier(len(calls), timeout=20)
    lock_wio_period = work_logs.lock_wio_period

    def lock_together(**kwargs):
        barrier.wait()
        return lock_wio_period(**kwargs)

    monkeypatch.setattr(work_logs, "lock_wio_period", lock_together)
    monkeypatch.setattr(endorsements, "lock_wio_period", lock_together)

    def run(call):
        try:
            return call().status_code
        finally:
            connection.close()

    with ThreadPoolExecutor(len(calls)) as pool:
        return [future.result(timeout=60) for future in [pool.submit(run, call) for call in calls]]


def assert_history_matches_state():
    for endorsement in Endorsement.objects.all():
        steps = [
            (event.metadata["from_state"], event.metadata["to_state"])
            for event in AuditEvent.objects.filter(
                target_type="endorsements.Endorsement", target_id=str(endorsement.pk)
            ).order_by("pk")
        ]
        assert [step[0] for step in steps] == [None, *(step[1] for step in steps[:-1])]
        assert steps[-1][1] == endorsement.state


@needs_postgres
@pytest.mark.django_db(transaction=True)
def test_endorse_and_withdraw_at_once_leave_one_consistent_state(team, monkeypatch):
    tag(team.owner, save(team.owner), team.colleague)
    pk = Endorsement.objects.get().pk
    statuses = race(
        monkeypatch,
        lambda: answer(team.colleague, pk, "endorse"),
        lambda: answer(team.colleague, pk, "withdraw"),
    )
    assert statuses == [204, 204]
    assert_history_matches_state()


@needs_postgres
@pytest.mark.django_db(transaction=True)
def test_tagging_at_once_never_passes_the_limit(team, monkeypatch):
    people = [member(team.company, f"p{n}@example.com", "P", str(n)) for n in range(6)]
    record = save(team.owner)
    tag(team.owner, record, *people[:4])
    statuses = race(
        monkeypatch,
        lambda: tag(team.owner, record, people[4]),
        lambda: tag(team.owner, record, people[5]),
    )
    assert sorted(statuses) == [200, 400]
    assert Endorsement.objects.count() == 5


@needs_postgres
@pytest.mark.django_db(transaction=True)
def test_the_same_tag_twice_at_once_creates_one(team, monkeypatch):
    record = save(team.owner)
    statuses = race(monkeypatch, *[lambda: tag(team.owner, record, team.colleague)] * 2)
    assert statuses == [200, 200]
    assert Endorsement.objects.count() == 1


@needs_postgres
@pytest.mark.django_db(transaction=True)
def test_remove_and_endorse_at_once_keep_exactly_one(team, monkeypatch):
    record = save(team.owner)
    tag(team.owner, record, team.colleague)
    pk = Endorsement.objects.get().pk
    url = f"/api/v1/work-in-office/{record.pk}/endorsements/{pk}/"
    statuses = race(
        monkeypatch,
        lambda: as_user(team.owner).delete(url),
        lambda: answer(team.colleague, pk, "endorse"),
    )
    assert statuses in ([204, 404], [409, 204])
    assert Endorsement.objects.exists() is (statuses[0] == 409)


@needs_postgres
@pytest.mark.django_db(transaction=True)
def test_leaving_the_office_and_endorsing_at_once_leaves_no_tag(team, monkeypatch):
    record = save(team.owner)
    tag(team.owner, record, team.colleague)
    reject(team, record)
    pk = Endorsement.objects.get().pk
    body = {"work_date": str(TODAY()), "location_choice": "not_in_office", "version": 2}
    statuses = race(
        monkeypatch,
        lambda: as_user(team.owner).put(
            f"/api/v1/work-in-office/{record.pk}/", body, content_type="application/json"
        ),
        lambda: answer(team.colleague, pk, "endorse"),
    )
    assert statuses[0] == 200
    assert statuses[1] in (204, 404)
    assert not Endorsement.objects.exists()
