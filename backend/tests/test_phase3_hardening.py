"""Regression tests for the Phase 3 audit: history, periods, approvals, ratio and privacy."""

import json
import runpy
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace

import pytest
import sentry_sdk
from django.contrib import admin
from django.core.exceptions import ValidationError
from django.core.management import CommandError, call_command
from django.db import IntegrityError, transaction
from django.test import override_settings
from django.urls import reverse
from django.utils import timezone
from sentry_sdk.transport import Transport

from apps.accounts.models import Company, CompanyMembership, ManagerAssignment, User
from apps.audit.models import AuditEvent
from apps.work_logs.approvals import approve_record, assign_pending_record, reject_scoped_record
from apps.work_logs.finalization import run_finalization
from apps.work_logs.lifecycle import synchronize_current_base_locations
from apps.work_logs.models import (
    BaseLocation,
    CompanyHoliday,
    EmployeeBaseLocationAssignment,
    EmployeeProjectAssignment,
    FinalizedLedgerRevision,
    FiscalPeriod,
    Project,
    ProjectBaseLocationAssignment,
    ProjectStatusRule,
    WorkInOfficeRecord,
    WorkIntentionOccurrence,
)
from apps.work_logs.ratio import ratio_ledger
from apps.work_logs.reports import report_for
from apps.work_logs.services import (
    effective_manager,
    reopen_fiscal_periods,
    reverse_approved_record,
    save_record,
)

Role = CompanyMembership.Role
State = WorkInOfficeRecord.ReviewState
IN_OFFICE = WorkInOfficeRecord.LocationChoice.IN_OFFICE
NOT_IN_OFFICE = WorkInOfficeRecord.LocationChoice.NOT_IN_OFFICE


def day(offset):
    return timezone.localdate() + timedelta(days=offset)


def past_weekday(offset):
    value = day(-offset)
    while value.weekday() >= 5:
        value -= timedelta(days=1)
    return value


def member(company, name, role=Role.EMPLOYEE, **user_fields):
    user = User.objects.create_user(email=f"{name}@example.com", **user_fields)
    return CompanyMembership.objects.create(user=user, company=company, role=role)


@pytest.fixture
def world(db):
    company = Company.objects.create(name="Yawn", slug="yawn")
    for status, fraction in (
        ("benched", "0.60"),
        ("same_base", "1.00"),
        ("different_base", "0.20"),
    ):
        ProjectStatusRule.objects.create(
            company=company,
            assignment_status=status,
            effective_from=date(2025, 1, 1),
            expected_fraction=Decimal(fraction),
        )
    return SimpleNamespace(
        company=company,
        employee=member(company, "employee"),
        manager=member(company, "manager", Role.MANAGER),
        hr=member(company, "hr", Role.HR_ADMIN, is_staff=True),
        period=FiscalPeriod.objects.create(
            company=company,
            name="Current",
            start_date=day(-31),
            end_date=day(40),
            state=FiscalPeriod.State.ACTIVE,
        ),
    )


def closed_period(world, **fields):
    return FiscalPeriod.objects.create(
        company=world.company,
        name="Closed",
        start_date=day(-60),
        end_date=day(-32),
        **{
            "reconciliation_cutoff": timezone.now() - timedelta(days=1),
            "state": FiscalPeriod.State.RECONCILIATION,
            **fields,
        },
    )


def claim(world, work_date, state=State.PENDING, **fields):
    return WorkInOfficeRecord.objects.create(
        work_date=work_date,
        location_choice=IN_OFFICE,
        review_state=state,
        **{
            "employee": world.employee,
            "approval_owner_snapshot": {"membership_id": world.manager.pk},
            **fields,
        },
    )


def decide(client, member, record, action, **body):
    client.force_login(member.user)
    return client.post(
        f"/api/v1/approvals/{record.pk}/{action}/",
        {"version": record.version, **body},
        content_type="application/json",
    )


# Fiscal period administration


def period_form(period, **changes):
    cutoff = timezone.localtime(period.reconciliation_cutoff)
    return {
        "company": period.company_id,
        "name": period.name,
        "start_date": period.start_date,
        "end_date": period.end_date,
        "reconciliation_cutoff_0": cutoff.date(),
        "reconciliation_cutoff_1": "23:59:59",
        **changes,
    }


def test_admin_cannot_type_a_period_state(world, client):
    client.force_login(world.hr.user)
    url = reverse("admin:work_logs_fiscalperiod_change", args=[world.period.pk])

    response = client.post(url, period_form(world.period, state="final", name="Renamed"))

    assert response.status_code == 302
    world.period.refresh_from_db()
    assert world.period.name == "Renamed"
    assert world.period.state == FiscalPeriod.State.ACTIVE


def test_admin_deletes_only_upcoming_periods(world, client):
    upcoming = FiscalPeriod.objects.create(
        company=world.company, name="Next", start_date=day(41), end_date=day(80)
    )
    client.force_login(world.hr.user)

    single = client.post(
        reverse("admin:work_logs_fiscalperiod_delete", args=[world.period.pk]), {"post": "yes"}
    )
    bulk = client.post(
        reverse("admin:work_logs_fiscalperiod_changelist"),
        {"action": "delete_selected", "_selected_action": world.period.pk, "post": "yes"},
    )
    allowed = client.post(
        reverse("admin:work_logs_fiscalperiod_delete", args=[upcoming.pk]), {"post": "yes"}
    )

    assert (single.status_code, bulk.status_code, allowed.status_code) == (403, 403, 302)
    assert list(FiscalPeriod.objects.all()) == [world.period]


def test_admin_cannot_move_a_started_period_into_the_future(world, client):
    client.force_login(world.hr.user)
    client.post(
        reverse("admin:work_logs_fiscalperiod_change", args=[world.period.pk]),
        period_form(world.period, start_date=day(1)),
    )
    world.period.refresh_from_db()
    assert world.period.start_date == day(-31)
    assert world.period.state == FiscalPeriod.State.ACTIVE


def test_ending_a_rule_without_a_successor_warns_but_saves(world, client):
    rule = ProjectStatusRule.objects.get(assignment_status="benched")
    client.force_login(world.hr.user)
    url = reverse("admin:work_logs_projectstatusrule_change", args=[rule.pk])
    body = {
        "company": world.company.pk,
        "assignment_status": "benched",
        "expected_fraction": "0.60",
        "effective_from": rule.effective_from,
        "effective_to": day(5),
    }
    warning = f"No Benched rule covers {day(6)}"

    assert warning in client.post(url, body, follow=True).content.decode()
    rule.refresh_from_db()
    assert rule.effective_to == day(5)

    ProjectStatusRule.objects.create(
        company=world.company,
        assignment_status="benched",
        effective_from=day(6),
        expected_fraction=Decimal("0.50"),
    )
    assert warning not in client.post(url, body, follow=True).content.decode()


def test_admin_save_applies_the_date_derived_period_state(world, client):
    world.period.delete()
    client.force_login(world.hr.user)
    body = {
        "company": world.company.pk,
        "name": "FY",
        "start_date": day(-1),
        "end_date": day(30),
        "reconciliation_cutoff_0": "",
        "reconciliation_cutoff_1": "",
    }

    assert client.post(reverse("admin:work_logs_fiscalperiod_add"), body).status_code == 302

    period = FiscalPeriod.objects.get()
    assert period.state == FiscalPeriod.State.ACTIVE
    assert AuditEvent.objects.filter(event_type="work_logs.period_state_advanced").exists()

    ProjectStatusRule.objects.all().delete()
    period.name = "FY renamed"
    response = client.post(
        reverse("admin:work_logs_fiscalperiod_change", args=[period.pk]),
        period_form(period),
        follow=True,
    )
    assert "Period states were not updated: Incomplete benched policy" in response.content.decode()
    period.refresh_from_db()
    assert period.name == "FY renamed"


def test_cloned_period_is_only_a_prefilled_form(world, client):
    client.force_login(world.hr.user)
    response = client.post(
        reverse("admin:work_logs_fiscalperiod_changelist"),
        {"action": "clone_selected_period", "_selected_action": world.period.pk},
    )
    form = client.get(response.url)

    assert form.status_code == 200
    initial = form.context["adminform"].form.initial
    assert initial["name"] == "Current copy"
    assert initial["start_date"] == world.period.end_date + timedelta(days=1)
    assert FiscalPeriod.objects.count() == 1


def test_database_allows_one_active_period_per_company(world):
    other = FiscalPeriod.objects.create(
        company=world.company, name="Next", start_date=day(41), end_date=day(80)
    )
    with pytest.raises(IntegrityError), transaction.atomic():
        FiscalPeriod.objects.filter(pk=other.pk).update(state=FiscalPeriod.State.ACTIVE)


# Correction after a reopen


def finalized_and_reopened(world, record_date):
    period = closed_period(world)
    record = claim(world, record_date)
    run_finalization(period.pk)
    reopen_fiscal_periods(period_ids=[period.pk], actor=world.hr.user, reason="Late evidence")
    record.refresh_from_db()
    assert record.review_state == State.EXPIRED_PENDING
    return period, record


def test_expired_claim_can_be_restored_and_approved_after_reopen(world, client):
    period, record = finalized_and_reopened(world, past_weekday(40))
    client.force_login(world.hr.user)

    client.post(
        reverse("admin:work_logs_workinofficerecord_changelist"),
        {
            "action": "reverse_approved_records",
            "_selected_action": record.pk,
            "apply": "1",
            "audit_reason": "Badge log confirms the day",
        },
    )

    record.refresh_from_db()
    assert record.review_state == State.PENDING
    event = AuditEvent.objects.get(
        event_type="work_logs.expired_claim_restored", target_id=str(record.pk)
    )
    assert event.actor == world.hr.user
    assert event.metadata["reason"] == "Badge log confirms the day"
    assert event.metadata["from_state"] == State.EXPIRED_PENDING

    assert decide(client, world.manager, record, "approve").status_code == 200
    run_finalization(period.pk)
    report = report_for(
        employee=world.employee, start_date=record.work_date, end_date=record.work_date
    )
    assert report["revision"].revision == 2
    assert report["approved_days"] == Decimal("1")


def finalize_in_admin(client, *periods, **body):
    return client.post(
        reverse("admin:work_logs_fiscalperiod_changelist"),
        {
            "action": "finalize_period",
            "_selected_action": [period.pk for period in periods],
            **body,
        },
        follow=True,
    )


CONFIRM = {"apply": "1", "audit_reason": "Corrections are done"}


def test_hr_finalizes_a_period_after_reading_the_consequences(world, client):
    period = closed_period(world)
    record = claim(world, past_weekday(40))
    intention = plan(world.employee, past_weekday(40))
    client.force_login(world.hr.user)

    page = finalize_in_admin(client, period).content.decode()
    assert "Pending claims that expire without credit: 1" in page
    assert "Member ledgers that freeze: 3" in page
    assert "deleted for good" in page
    assert "not everyone with Planner data was sent the purge notice" in page
    assert "PRIVATE_SENTINEL" not in page
    for reason in ("", "<b>x</b>"):
        finalize_in_admin(client, period, apply="1", audit_reason=reason)
    period.refresh_from_db()
    assert period.state == FiscalPeriod.State.RECONCILIATION

    assert "is final." in finalize_in_admin(client, period, **CONFIRM).content.decode()

    period.refresh_from_db()
    record.refresh_from_db()
    assert period.state == FiscalPeriod.State.FINAL
    assert record.review_state == State.EXPIRED_PENDING
    assert not WorkIntentionOccurrence.objects.filter(pk=intention.pk).exists()
    assert FinalizedLedgerRevision.objects.filter(period=period).count() == 3
    event = AuditEvent.objects.get(event_type="work_logs.period_finalized")
    assert event.actor == world.hr.user
    assert event.metadata == {"reason": "Corrections are done"}

    assert "is already final." in finalize_in_admin(client, period, **CONFIRM).content.decode()
    with pytest.raises(ValidationError, match="already final"):
        run_finalization(period.pk, actor=world.hr.user, reason="Second click")
    assert AuditEvent.objects.filter(event_type="work_logs.period_finalized").count() == 1


def test_hr_finalizes_a_reopened_period_into_a_new_revision(world, client):
    period, _ = finalized_and_reopened(world, past_weekday(40))
    AuditEvent.objects.create(
        event_type="work_logs.planner_purge_notified",
        target_type="work_logs.FiscalPeriod",
        target_id=str(period.pk),
        metadata={"membership_id": world.employee.pk},
    )
    client.force_login(world.hr.user)

    assert (
        "The Planner purge notice was sent." in finalize_in_admin(client, period).content.decode()
    )
    finalize_in_admin(client, period, **CONFIRM)

    period.refresh_from_db()
    assert period.state == FiscalPeriod.State.FINAL
    revisions = FinalizedLedgerRevision.objects.filter(employee=world.employee)
    assert revisions.count() == 2


def test_finalize_action_refuses_wrong_periods_and_people(world, client):
    old = closed_period(world)
    client.force_login(world.hr.user)
    both = finalize_in_admin(client, old, world.period, **CONFIRM)
    assert "Select one period to finalize." in both.content.decode()
    early = finalize_in_admin(client, world.period, **CONFIRM)
    assert "has not reached its cutoff." in early.content.decode()

    other = Company.objects.create(name="Other", slug="other")
    client.force_login(member(other, "other-hr", Role.HR_ADMIN, is_staff=True).user)
    finalize_in_admin(client, old, **CONFIRM)
    client.force_login(member(world.company, "staff", Role.MANAGER, is_staff=True).user)
    assert finalize_in_admin(client, old, **CONFIRM).status_code == 403

    old.refresh_from_db()
    assert old.state == FiscalPeriod.State.RECONCILIATION
    assert not FinalizedLedgerRevision.objects.exists()


@pytest.mark.parametrize("unexpected", [False, True])
def test_failed_admin_finalization_changes_nothing(world, client, monkeypatch, unexpected):
    period = closed_period(world)
    record = claim(world, past_weekday(40))
    if unexpected:

        def fail(period):
            raise RuntimeError("PRIVATE_SENTINEL")

        monkeypatch.setattr("apps.work_logs.finalization.purge_intentions_for_period", fail)
        message = "An unexpected error occurred."
    else:
        ProjectStatusRule.objects.all().delete()
        message = "No effective policy rule covers benched"
    client.force_login(world.hr.user)

    page = finalize_in_admin(client, period, **CONFIRM).content.decode()

    assert "was not finalized and nothing changed" in page
    assert message in page
    assert "PRIVATE_SENTINEL" not in page
    period.refresh_from_db()
    record.refresh_from_db()
    assert period.state == FiscalPeriod.State.RECONCILIATION
    assert record.review_state == State.PENDING
    assert not FinalizedLedgerRevision.objects.exists()
    assert not period.finalization_steps.exists()


def test_bulk_reversal_reports_a_record_that_changed(world, client, monkeypatch):
    record = claim(world, day(0), State.APPROVED, approval_method="manager_approved")

    def stale(**kwargs):
        raise RuntimeError("stale")

    monkeypatch.setattr("apps.work_logs.admin.reverse_approved_record", stale)
    client.force_login(world.hr.user)
    response = client.post(
        reverse("admin:work_logs_workinofficerecord_changelist"),
        {
            "action": "reverse_approved_records",
            "_selected_action": record.pk,
            "apply": "1",
            "audit_reason": "Check",
        },
        follow=True,
    )
    assert response.status_code == 200
    assert "record changed." in response.content.decode()


def test_expired_claim_without_a_reopened_period_stays_closed(world):
    record = claim(world, past_weekday(5), State.EXPIRED_PENDING)
    with pytest.raises(ValidationError, match="reopened fiscal period"):
        reverse_approved_record(record=record, actor=world.hr.user, reason="Please")


def test_rejection_in_a_reopened_period_leaves_time_to_correct(world):
    closed_period(world, reopened_at=timezone.now())
    record = claim(world, past_weekday(40))

    rejected = reject_scoped_record(
        manager=world.manager, record_id=record.pk, version=1, reason="No badge"
    )
    assert rejected.correction_deadline > timezone.now()

    corrected = save_record(
        employee=world.employee,
        work_date=record.work_date,
        location_choice=NOT_IN_OFFICE,
        version=rejected.version,
        expected_record_id=record.pk,
    )
    assert corrected.review_state == State.NOT_REQUIRED


def test_rejection_deadline_is_still_capped_before_the_cutoff(world):
    cutoff = timezone.now() + timedelta(hours=2)
    closed_period(world, reconciliation_cutoff=cutoff)
    record = claim(world, past_weekday(40))
    rejected = reject_scoped_record(
        manager=world.manager, record_id=record.pk, version=1, reason="No badge"
    )
    assert rejected.correction_deadline == cutoff


# Scheduled fiscal jobs


def pass_time(monkeypatch, **delta):
    later = timezone.now() + timedelta(**delta)
    monkeypatch.setattr(timezone, "now", lambda: later)


def plan(employee, work_date):
    return WorkIntentionOccurrence.objects.create(
        employee=employee,
        date=work_date,
        location="office",
        commitment="firm",
        note="PRIVATE_SENTINEL",
    )


def test_fiscal_jobs_advance_notify_and_finalize_once(world, mailoutbox, monkeypatch):
    world.period.state = FiscalPeriod.State.UPCOMING
    world.period.save()
    closing = closed_period(
        world,
        reconciliation_cutoff=timezone.now() + timedelta(days=3),
        state=FiscalPeriod.State.UPCOMING,
    )
    pending = claim(world, past_weekday(40))
    plan(world.employee, past_weekday(40))

    for _ in range(2):
        call_command("run_fiscal_jobs")
    world.period.refresh_from_db()
    closing.refresh_from_db()
    assert world.period.state == FiscalPeriod.State.ACTIVE
    assert closing.state == FiscalPeriod.State.RECONCILIATION
    assert WorkIntentionOccurrence.objects.exists()

    pass_time(monkeypatch, days=4)
    for _ in range(2):
        call_command("run_fiscal_jobs")
    closing.refresh_from_db()
    pending.refresh_from_db()
    assert closing.state == FiscalPeriod.State.FINAL
    assert pending.review_state == State.EXPIRED_PENDING
    assert not WorkIntentionOccurrence.objects.exists()
    assert [message.to for message in mailoutbox] == [["employee@example.com"]]
    assert "Closed" in mailoutbox[0].body
    assert "PRIVATE_SENTINEL" not in mailoutbox[0].body
    assert AuditEvent.objects.filter(event_type="work_logs.period_finalized").count() == 1


def test_first_run_leaves_periods_already_past_their_cutoff_to_a_person(world, capsys):
    old = closed_period(world)
    pending = claim(world, past_weekday(40))
    plan(world.employee, past_weekday(40))

    call_command("run_fiscal_jobs")

    old.refresh_from_db()
    pending.refresh_from_db()
    assert old.state == FiscalPeriod.State.RECONCILIATION
    assert pending.review_state == State.PENDING
    assert WorkIntentionOccurrence.objects.exists()
    assert f"finalize_fiscal_period {old.pk}" in capsys.readouterr().err


def test_automatic_finalization_rechecks_a_reopen_under_its_lock(world):
    period = closed_period(world, reopened_at=timezone.now())
    run_finalization(period.pk, automatic=True)
    period.refresh_from_db()
    assert period.state == FiscalPeriod.State.RECONCILIATION


def test_purge_notice_continues_after_a_bad_address_and_mails_once(world, monkeypatch, caplog):
    closed_period(world, reconciliation_cutoff=timezone.now() + timedelta(days=3))
    for person in (world.employee, world.manager, world.hr):
        plan(person, past_weekday(40))
    sent = []

    def send(**message):
        if message["recipient_list"] == ["manager@example.com"]:
            raise OSError("550 manager@example.com")
        sent.extend(message["recipient_list"])

    monkeypatch.setattr("apps.work_logs.planner.send_mail", send)
    for _ in range(2):
        with pytest.raises(CommandError, match="PlannerPurgeNotificationDeliveryError"):
            call_command("run_fiscal_jobs")
    assert sent == ["employee@example.com", "hr@example.com"]
    assert "manager@example.com" not in caplog.text


def test_one_company_cannot_block_the_fiscal_jobs_of_another(world):
    broken = Company.objects.create(name="Broken", slug="broken")
    FiscalPeriod.objects.create(company=broken, name="B", start_date=day(-1), end_date=day(5))
    FiscalPeriod.objects.filter(pk=world.period.pk).update(state=FiscalPeriod.State.UPCOMING)

    with pytest.raises(CommandError, match=f"advance periods of company {broken.pk}: Incomplete"):
        call_command("run_fiscal_jobs")

    world.period.refresh_from_db()
    assert world.period.state == FiscalPeriod.State.ACTIVE


def test_uncomputable_inactive_member_does_not_block_finalization(located):
    period = closed_period(located)
    left = member(located.company, "left")
    left.is_active = False
    left.save()
    for person in (located.employee, located.manager, located.hr):
        EmployeeProjectAssignment.objects.create(
            employee=person,
            project=located.project,
            effective_from=day(-60),
            effective_to=day(-32),
        )
    ProjectStatusRule.objects.filter(assignment_status="benched").delete()

    run_finalization(period.pk)

    step = period.finalization_steps.get(key="freeze_ledgers")
    assert step.metadata == {
        "revisions_created": 3,
        "skipped_inactive_membership_ids": [left.pk],
    }


def test_uncomputable_active_member_still_blocks_finalization(world):
    period = closed_period(world)
    ProjectStatusRule.objects.filter(assignment_status="benched").delete()
    with pytest.raises(ValidationError, match="No effective policy rule covers benched"):
        run_finalization(period.pk)


def test_fiscal_jobs_never_finalize_a_reopened_period(world):
    period, _ = finalized_and_reopened(world, past_weekday(40))

    call_command("run_fiscal_jobs")

    period.refresh_from_db()
    assert period.state == FiscalPeriod.State.RECONCILIATION
    call_command("finalize_fiscal_period", period.pk)
    period.refresh_from_db()
    assert period.state == FiscalPeriod.State.FINAL


def test_fiscal_jobs_continue_after_a_failure_without_private_output(world, monkeypatch):
    closed = closed_period(world, reconciliation_cutoff=timezone.now() + timedelta(days=3))
    call_command("run_fiscal_jobs")
    pass_time(monkeypatch, days=4)

    def fail(*args, **kwargs):
        raise RuntimeError("PRIVATE_SENTINEL")

    monkeypatch.setattr(
        "apps.work_logs.management.commands.run_fiscal_jobs.advance_fiscal_period_states", fail
    )
    with pytest.raises(CommandError) as error:
        call_command("run_fiscal_jobs")

    label = f"advance periods of company {world.company.pk}"
    assert str(error.value) == f"Fiscal jobs failed: {label}: RuntimeError"
    closed.refresh_from_db()
    assert closed.state == FiscalPeriod.State.FINAL


# Reproducible history


def expected_days(world, start=-20, end=-1):
    return ratio_ledger(
        employee=CompanyMembership.objects.get(pk=world.employee.pk),
        start_date=day(start),
        end_date=day(end),
        as_of_date=day(end),
    )["expected_fraction_sum"]


@pytest.fixture
def located(world):
    world.here, world.there = (
        BaseLocation.objects.create(company=world.company, name=name, code=name)
        for name in ("here", "there")
    )
    world.employee.base_location = world.here
    world.employee.save()
    world.project = Project.objects.create(
        company=world.company, name="Core", code="core", base_location=world.here
    )
    EmployeeProjectAssignment.objects.create(
        employee=world.employee, project=world.project, effective_from=day(-31)
    )
    return world


@pytest.mark.parametrize(
    ("model", "owner"),
    [
        (EmployeeBaseLocationAssignment, "employee"),
        (ProjectBaseLocationAssignment, "project"),
    ],
)
def test_moving_today_keeps_past_ratios(located, model, owner):
    before = expected_days(located)

    model.objects.create(
        **{owner: getattr(located, owner)}, base_location=located.there, effective_from=day(0)
    )

    assert expected_days(located) == before
    assert model.objects.get(effective_to=day(-1)).base_location == located.here


@pytest.mark.parametrize(
    ("model", "owner"),
    [
        (EmployeeBaseLocationAssignment, "employee"),
        (ProjectBaseLocationAssignment, "project"),
    ],
)
def test_future_move_taking_effect_keeps_uncovered_days(located, model, owner):
    owner_value = {owner: getattr(located, owner)}
    # bulk_create stands for rows saved before undated days were protected.
    model.objects.bulk_create(
        [
            model(
                **owner_value,
                base_location=located.here,
                effective_from=day(-10),
                effective_to=day(2),
            ),
            model(**owner_value, base_location=located.there, effective_from=day(10)),
        ]
    )
    before = expected_days(located, -20, 9)

    at = timezone.now() + timedelta(days=10)
    assert synchronize_current_base_locations(at=at) == 1
    assert synchronize_current_base_locations(at=at) == 0

    getattr(located, owner).refresh_from_db()
    assert getattr(located, owner).base_location == located.there
    assert expected_days(located, -20, 9) == before


def test_first_location_of_a_person_keeps_past_ratios(located, client):
    located.employee.base_location = None
    located.employee.save()
    before = expected_days(located)

    EmployeeBaseLocationAssignment.objects.create(
        employee=located.employee, base_location=located.here, effective_from=day(0)
    )

    assert expected_days(located) == before
    pinned = EmployeeBaseLocationAssignment.objects.get(base_location=None)
    assert str(pinned).endswith("no base location")
    client.force_login(located.employee.user)
    assert client.get("/api/v1/profile/").json()["base_location"] == "here"

    client.force_login(located.hr.user)
    refused = client.post(
        reverse("admin:work_logs_employeebaselocationassignment_add"),
        {"employee": located.manager.pk, "base_location": "", "effective_from": day(0)},
    )
    assert "base_location" in refused.context["adminform"].form.errors


def test_admin_cannot_edit_current_locations_in_place(located, client):
    before = expected_days(located)
    client.force_login(User.objects.create_superuser(email="root@example.com"))

    client.post(
        reverse("admin:work_logs_project_change", args=[located.project.pk]),
        {
            "company": located.company.pk,
            "name": "Core",
            "code": "core",
            "base_location": located.there.pk,
            "is_active": "on",
        },
    )
    client.post(
        reverse("admin:accounts_companymembership_change", args=[located.employee.pk]),
        {
            "user": located.employee.user_id,
            "company": located.company.pk,
            "role": Role.EMPLOYEE,
            "base_location": located.there.pk,
        },
    )

    located.project.refresh_from_db()
    located.employee.refresh_from_db()
    assert located.project.base_location == located.here
    assert located.employee.base_location == located.here
    assert expected_days(located) == before


def test_leap_day_counts_as_one_ordinary_day(world):
    ProjectStatusRule.objects.all().delete()
    ProjectStatusRule.objects.create(
        company=world.company,
        assignment_status="benched",
        effective_from=date(2028, 2, 1),
        effective_to=date(2028, 2, 29),
        expected_fraction=Decimal("0.60"),
    )
    result = ratio_ledger(
        employee=world.employee,
        start_date=date(2028, 2, 28),
        end_date=date(2028, 2, 29),
        as_of_date=date(2028, 2, 29),
    )
    assert [row.date.day for row in result["days"]] == [28, 29]
    assert result["expected_fraction_sum"] == Decimal("1.20")


def test_frozen_ledger_covers_inactive_members_and_names_its_inputs(located):
    period = closed_period(located)
    assignment = EmployeeProjectAssignment.objects.create(
        employee=member(located.company, "leaver"),
        project=located.project,
        effective_from=day(-60),
    )
    leaver = assignment.employee
    move = ProjectBaseLocationAssignment.objects.create(
        project=located.project, base_location=located.here, effective_from=day(-60)
    )
    record = claim(
        located,
        past_weekday(40),
        State.APPROVED,
        employee=leaver,
        approval_method=WorkInOfficeRecord.ApprovalMethod.MANAGER_APPROVED,
        note="PRIVATE_SENTINEL",
    )
    leaver.is_active = False
    leaver.save()

    run_finalization(period.pk)

    revision = FinalizedLedgerRevision.objects.get(employee=leaver)
    inputs = revision.input_versions
    assert inputs["project_assignments"] == [assignment.pk]
    assert inputs["project_base_locations"] == [move.pk]
    assert inputs["employee_base_locations"] == []
    assert inputs["policy_rules"] == [
        ProjectStatusRule.objects.get(assignment_status="different_base").pk
    ]
    assert inputs["record_versions"] == {str(record.pk): 1}
    assert inputs["transition_baseline"] is None
    assert "PRIVATE_SENTINEL" not in json.dumps([inputs, revision.ledger, revision.summary])
    leaver.is_active = True
    leaver.save()
    report = report_for(employee=leaver, start_date=day(-60), end_date=day(-32))
    assert report["approved_days"] == Decimal("1")


# Approval ownership and decisions


def test_second_decision_conflicts_and_keeps_the_first(world, client):
    record = claim(world, day(0))
    assert decide(client, world.manager, record, "approve").status_code == 200

    for action, body in (("approve", {}), ("reject", {"reason": "Too late"})):
        response = decide(client, world.manager, record, action, **body)
        assert response.status_code == 409

    outsider = member(world.company, "outsider", Role.MANAGER)
    assert decide(client, outsider, record, "approve").status_code == 400
    record.refresh_from_db()
    assert record.review_state == State.APPROVED
    assert record.approver_note == ""


def test_nobody_owns_or_decides_their_own_claim(world, client):
    manager = world.manager
    own = save_record(employee=manager, work_date=day(0), location_choice=IN_OFFICE)
    assert own.review_state == State.PENDING_ASSIGNMENT

    response = decide(
        client,
        world.hr,
        own,
        "assign",
        manager_membership_id=manager.pk,
        reason="Self",
    )
    assert response.status_code == 400
    assert "other than the person who made this claim" in response.json()["detail"]

    # A row written before this rule, or around the model, still gives no authority.
    WorkInOfficeRecord.objects.filter(pk=own.pk).update(
        review_state=State.PENDING, approval_owner_snapshot={"membership_id": manager.pk}
    )
    assert decide(client, manager, own, "approve").status_code == 400
    assert decide(client, manager, own, "reject", reason="No").status_code == 400
    assert client.get("/api/v1/approvals/").json() == []
    assert client.get("/api/v1/approvals/count/").json()["count"] == 0
    assert client.get(f"/api/v1/approvals/{own.pk}/").status_code == 404

    other = member(world.company, "other-manager", Role.MANAGER)
    own.refresh_from_db()
    assign_pending_record(
        hr=world.hr, record_id=own.pk, manager_id=other.pk, version=own.version, reason="Cover"
    )
    own.refresh_from_db()
    approved = approve_record(manager=other, record_id=own.pk, version=own.version)

    WorkInOfficeRecord.objects.filter(pk=own.pk).update(
        approval_owner_snapshot={"membership_id": manager.pk}
    )
    reversed_record = reverse_approved_record(
        record=approved, actor=world.hr.user, reason="Check again"
    )
    assert reversed_record.review_state == State.PENDING_ASSIGNMENT


def test_effective_manager_skips_a_self_assignment(world):
    ManagerAssignment.objects.bulk_create(
        [ManagerAssignment(manager=world.manager, employee=world.manager, effective_from=day(-10))]
    )
    assert effective_manager(world.manager, day(0)) is None


def test_later_manager_change_does_not_move_a_decision(world, client):
    successor = member(world.company, "successor", Role.MANAGER)
    assignment = ManagerAssignment.objects.create(
        manager=world.manager, employee=world.employee, effective_from=day(-5)
    )
    record = save_record(employee=world.employee, work_date=day(0), location_choice=IN_OFFICE)
    assert decide(client, world.manager, record, "approve").status_code == 200
    assignment.effective_to = day(0)
    assignment.save()
    ManagerAssignment.objects.create(
        manager=successor, employee=world.employee, effective_from=day(1)
    )

    record.refresh_from_db()
    assert record.approval_owner_snapshot["membership_id"] == world.manager.pk
    assert record.approved_by_snapshot["membership_id"] == world.manager.pk
    url = f"/api/v1/approvals/{record.pk}/timeline/"
    assert client.get(url).status_code == 200
    client.force_login(successor.user)
    assert client.get(url).status_code == 404


@override_settings(CORS_ALLOWED_ORIGINS=["https://app.example.com"])
def test_ownership_paging_header_is_readable_cross_origin(world, client):
    client.force_login(world.hr.user)
    response = client.get("/api/v1/approvals/ownership/", HTTP_ORIGIN="https://app.example.com")
    assert response["X-Has-Next"] == "false"
    assert "X-Has-Next" in response["Access-Control-Expose-Headers"]


# Manager assignments in Django Admin


def test_manager_assignment_admin_is_audited_and_company_scoped(world, client):
    foreign = Company.objects.create(name="Other", slug="other")
    foreign_employee = member(foreign, "foreign-employee")
    foreign_assignment = ManagerAssignment.objects.create(
        manager=member(foreign, "foreign-manager", Role.MANAGER),
        employee=foreign_employee,
        effective_from=day(5),
    )
    client.force_login(world.hr.user)
    add_url = reverse("admin:accounts_managerassignment_add")
    body = {
        "manager": world.manager.pk,
        "employee": world.employee.pk,
        "is_active": "on",
        "effective_from": day(5),
    }

    assert client.post(add_url, {**body, "employee": foreign_employee.pk}).status_code == 200
    assert client.post(add_url, body).status_code == 302

    assignment = ManagerAssignment.objects.get(employee=world.employee)
    saved = AuditEvent.objects.get(event_type="accounts.admin_saved")
    assert saved.actor == world.hr.user
    assert saved.target_type == "accounts.ManagerAssignment"
    assert saved.metadata["employee_id"] == world.employee.pk
    assert saved.metadata["manager_id"] == world.manager.pk
    assert saved.metadata["effective_from"] == day(5).isoformat()

    listing = client.get(reverse("admin:accounts_managerassignment_changelist"))
    assert list(listing.context["cl"].queryset) == [assignment]
    foreign_url = reverse("admin:accounts_managerassignment_delete", args=[foreign_assignment.pk])
    client.post(foreign_url, {"post": "yes"})
    assert ManagerAssignment.objects.filter(pk=foreign_assignment.pk).exists()

    client.post(
        reverse("admin:accounts_managerassignment_delete", args=[assignment.pk]), {"post": "yes"}
    )
    deleted = AuditEvent.objects.get(event_type="accounts.admin_deleted")
    assert deleted.target_id == str(assignment.pk)

    client.force_login(world.manager.user)
    assert client.get(add_url).status_code == 302  # Not staff: sent to the admin login.


def test_started_manager_assignment_survives_an_admin_delete(world, client):
    assignment = ManagerAssignment.objects.create(
        manager=world.manager, employee=world.employee, effective_from=day(-5)
    )
    client.force_login(world.hr.user)
    response = client.post(
        reverse("admin:accounts_managerassignment_delete", args=[assignment.pk]),
        {"post": "yes"},
        follow=True,
    )
    assert "Started manager assignments cannot be deleted." in response.content.decode()
    assert ManagerAssignment.objects.filter(pk=assignment.pk).exists()
    assert not AuditEvent.objects.filter(event_type="accounts.admin_deleted").exists()


def test_assignment_of_a_demoted_manager_can_be_ended(world, client):
    assignment = ManagerAssignment.objects.create(
        manager=world.manager, employee=world.employee, effective_from=day(-5)
    )
    world.manager.role = Role.EMPLOYEE
    world.manager.save()
    client.force_login(world.hr.user)
    response = client.post(
        reverse("admin:accounts_managerassignment_change", args=[assignment.pk]),
        {"effective_to": day(0)},
    )
    assert response.status_code == 302
    assignment.refresh_from_db()
    assert assignment.effective_to == day(0)
    with pytest.raises(ValidationError, match="must have manager role"):
        ManagerAssignment.objects.create(
            manager=world.manager, employee=world.employee, effective_from=day(1)
        )


def test_superuser_membership_edit_is_audited(world, client):
    client.force_login(User.objects.create_superuser(email="root@example.com"))
    client.post(
        reverse("admin:accounts_companymembership_change", args=[world.employee.pk]),
        {
            "user": world.employee.user_id,
            "company": world.company.pk,
            "role": Role.MANAGER,
        },
    )
    event = AuditEvent.objects.get(event_type="accounts.admin_saved")
    assert event.target_id == str(world.employee.pk)
    assert event.metadata["changed_fields"] == ["role"]
    assert event.metadata["role"] == Role.MANAGER


@override_settings(WIO_ENFORCE_SINGLE_COMPANY=True)
def test_production_rule_allows_one_active_membership_per_user(world):
    archived = Company.objects.create(name="Old", slug="old", is_active=False)
    membership = CompanyMembership(user=world.employee.user, company=archived)
    membership.save()
    Company.objects.filter(pk=archived.pk).update(is_active=True)
    membership = CompanyMembership.objects.get(pk=membership.pk)
    with pytest.raises(ValidationError, match="only one active company membership"):
        membership.save()


# Employee records


def put_record(client, record, **body):
    return client.put(
        f"/api/v1/work-in-office/{record.pk}/",
        {"work_date": str(record.work_date), "version": record.version, **body},
        content_type="application/json",
    )


def test_rejected_claim_on_a_new_holiday_can_only_become_not_in_office(world, client):
    record = claim(
        world,
        day(0),
        State.REJECTED,
        correction_deadline=timezone.now() + timedelta(hours=5),
    )
    CompanyHoliday.objects.create(company=world.company, date=day(0), name="New holiday")
    client.force_login(world.employee.user)

    refused = put_record(client, record, location_choice=IN_OFFICE)
    assert refused.status_code == 400
    assert refused.json()["detail"] == "This date is ineligible: Public holiday."
    record.refresh_from_db()
    assert record.review_state == State.REJECTED

    assert put_record(client, record, location_choice=NOT_IN_OFFICE).status_code == 200


def test_hr_can_close_an_old_rejection_on_an_ineligible_date(world, client):
    record = claim(
        world,
        past_weekday(10),
        State.REJECTED,
        correction_deadline=timezone.now() + timedelta(hours=5),
    )
    CompanyHoliday.objects.create(company=world.company, date=record.work_date, name="New holiday")
    client.force_login(world.hr.user)
    url = reverse("admin:work_logs_workinofficerecord_change", args=[record.pk])

    refused = client.post(url, {"location_choice": IN_OFFICE, "override_reason": "Fix"})
    assert refused.status_code == 200
    accepted = client.post(url, {"location_choice": NOT_IN_OFFICE, "override_reason": "Fix"})

    assert accepted.status_code == 302
    record.refresh_from_db()
    assert record.review_state == State.NOT_REQUIRED


def test_not_in_office_record_is_editable_only_inside_the_date_window(world, client):
    fields = {"location_choice": NOT_IN_OFFICE, "approval_owner_snapshot": {}}
    today, old = (
        WorkInOfficeRecord.objects.create(
            employee=world.employee, work_date=value, review_state=State.NOT_REQUIRED, **fields
        )
        for value in (day(0), day(-2))
    )
    client.force_login(world.employee.user)

    assert put_record(client, today, location_choice=IN_OFFICE).status_code == 200
    closed = put_record(client, old, location_choice=IN_OFFICE)
    assert closed.status_code == 400
    assert "closed" in closed.json()["detail"]


def test_record_list_defaults_and_filters(world, client):
    this_month = [claim(world, day(0)), claim(world, day(-1), State.EXPIRED_PENDING)]
    last_month = WorkInOfficeRecord.objects.create(
        employee=world.employee,
        work_date=date(2026, 6, 30),
        location_choice=NOT_IN_OFFICE,
        review_state=State.NOT_REQUIRED,
    )
    client.force_login(world.employee.user)

    def listed(query=""):
        response = client.get(f"/api/v1/work-in-office/{query}")
        assert response.status_code == 200
        return [item["id"] for item in response.json()]

    ids = [record.pk for record in this_month]
    assert listed() == ids
    assert listed("?month=2026-06") == [last_month.pk]
    assert listed("?start_date=2026-06-30&end_date=2026-07-23") == [ids[1], last_month.pk]
    assert listed("?review_state=pending") == ids[:1]
    query = "?start_date=2026-06-01&end_date=2026-07-31&location_choice=not_in_office"
    assert listed(query) == [last_month.pk]


# Ratio results


def test_report_defaults_to_the_period_through_today(world, client):
    client.force_login(world.employee.user)
    report = client.get("/api/v1/reports/").json()
    assert report["ledger"][0]["date"] == world.period.start_date.isoformat()
    assert report["ledger"][-1]["date"] == day(0).isoformat()


@pytest.mark.parametrize(
    ("state", "approved", "submitted"),
    [
        (State.DRAFT, "0", "0"),
        (State.PENDING, "0", "1"),
        (State.PENDING_ASSIGNMENT, "0", "1"),
        (State.REJECTED, "0", "1"),
        (State.EXPIRED_PENDING, "0", "1"),
        (State.APPROVED, "1", "1"),
    ],
)
def test_only_approval_earns_official_credit(located, state, approved, submitted):
    ProjectStatusRule.objects.filter(assignment_status="same_base").delete()
    ProjectBaseLocationAssignment.objects.create(
        project=located.project, base_location=located.there, effective_from=day(-31)
    )
    record = claim(
        located,
        past_weekday(3),
        state,
        approval_method="manager_approved" if state == State.APPROVED else None,
    )
    result = report_for(
        employee=CompanyMembership.objects.get(pk=located.employee.pk),
        start_date=record.work_date,
        end_date=record.work_date,
    )
    assert result["ledger"][0]["assignment_status"] == "different_base"
    assert result["expected_fraction_sum"] == Decimal("0.20")
    assert result["approved_days"] == Decimal(approved)
    assert result["self_submitted_days"] == Decimal(submitted)
    assert result["ratio_display"] == ("500.00%" if approved == "1" else "0.00%")


def test_submission_to_ratio_and_heatmap_journey(world, client):
    ManagerAssignment.objects.create(
        manager=world.manager, employee=world.employee, effective_from=day(-5)
    )
    client.force_login(world.employee.user)
    created = client.post(
        "/api/v1/work-in-office/",
        {"work_date": str(day(0)), "location_choice": IN_OFFICE},
        content_type="application/json",
    )
    assert created.status_code == 201
    record = WorkInOfficeRecord.objects.get()
    assert decide(client, world.manager, record, "approve").status_code == 200

    client.force_login(world.employee.user)
    today = day(0)
    report = client.get(f"/api/v1/reports/?start_date={today}&end_date={today}").json()
    assert report["ratio_display"] == "166.67%"
    heatmap = client.get(f"/api/v1/dashboard/heatmap/?year={today.year}&month={today.month}")
    assert heatmap.status_code == 200
    assert '"approved"' in heatmap.content.decode()


def test_profile_and_preferences_cannot_change_identity(world, client):
    client.force_login(world.employee.user)
    assert client.put("/api/v1/profile/", {"role": "manager"}).status_code == 405
    assert client.patch("/api/v1/profile/", {"role": "manager"}).status_code == 405
    world.employee.refresh_from_db()
    assert world.employee.role == Role.EMPLOYEE


# Sentry


def test_sentry_settings_keep_request_bodies_and_variables_out_of_events(
    world, client, monkeypatch
):
    options = {}
    with monkeypatch.context() as patch:
        patch.setenv("SENTRY_DSN", "https://key@example.invalid/1")
        patch.setattr(sentry_sdk, "init", lambda **kwargs: options.update(kwargs))
        runpy.run_path(str(Path(__file__).resolve().parents[1] / "config" / "settings" / "base.py"))
    assert options["max_request_body_size"] == "never"
    assert options["include_local_variables"] is False
    assert options["send_default_pii"] is False

    events = []

    class MemoryTransport(Transport):
        def capture_envelope(self, envelope):
            events.extend(
                json.dumps(item.payload.json, default=str)
                for item in envelope.items
                if item.type == "event"
            )

    def fail(**kwargs):
        raise OSError("database down")

    monkeypatch.setattr("apps.work_logs.views.save_record", fail)
    monkeypatch.setattr("apps.work_logs.views.safe_failure_response", fail)
    client.raise_request_exception = False
    client.force_login(world.employee.user)
    sentry_sdk.init(**options, transport=MemoryTransport)
    try:
        response = client.post(
            "/api/v1/work-in-office/",
            {"work_date": str(day(0)), "location_choice": IN_OFFICE, "note": "PRIVATE_SENTINEL"},
            content_type="application/json",
        )
        sentry_sdk.flush()
    finally:
        sentry_sdk.init()
    assert response.status_code == 500
    assert events
    assert "PRIVATE_SENTINEL" not in "".join(events)
    assert "employee@example.com" not in "".join(events)


def test_audit_events_have_no_admin_page():
    assert AuditEvent not in admin.site._registry
