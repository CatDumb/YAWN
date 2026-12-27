import importlib
import json
from datetime import date, timedelta
from decimal import Decimal

import pytest
from django.apps import apps
from django.core.exceptions import ValidationError
from django.db import connection
from django.test.utils import CaptureQueriesContext

from apps.accounts.models import Company, CompanyMembership, User
from apps.work_logs.models import (
    ApprovedLeave,
    CompanyHoliday,
    FiscalPeriod,
    ProjectStatusRule,
    WorkInOfficeRecord,
    WorkIntentionOccurrence,
    WorkIntentionSeries,
)
from apps.work_logs.planner import (
    edit_intention,
    preview,
    projection,
    purge_intentions_for_period,
    save_intentions,
)
from apps.work_logs.reports import report_for

# conftest freezes the company date on this Friday.
TODAY = date(2026, 7, 24)
MONDAY = date(2026, 7, 27)
PERIOD_START = date(2026, 7, 20)
PERIOD_END = date(2026, 7, 31)


@pytest.fixture
def employee(db):
    company = Company.objects.create(name="Yawn", slug="yawn")
    FiscalPeriod.objects.create(
        company=company,
        name="Current",
        start_date=PERIOD_START,
        end_date=PERIOD_END,
        state=FiscalPeriod.State.ACTIVE,
    )
    ProjectStatusRule.objects.create(
        company=company,
        assignment_status=ProjectStatusRule.AssignmentStatus.BENCHED,
        effective_from=PERIOD_START,
        expected_fraction=Decimal("0.60"),
    )
    user = User.objects.create_user(email="planner@example.com")
    return CompanyMembership.objects.create(user=user, company=company)


@pytest.fixture
def api(client, employee):
    client.force_login(employee.user)
    return client


def plan(employee, start, end=None, **values):
    defaults = {"location": "office", "commitment": "firm", "note": "Private"}
    return save_intentions(employee=employee, start=start, end=end or start, **defaults | values)


def approve(employee, work_date):
    WorkInOfficeRecord.objects.create(
        employee=employee,
        work_date=work_date,
        location_choice=WorkInOfficeRecord.LocationChoice.IN_OFFICE,
        review_state=WorkInOfficeRecord.ReviewState.APPROVED,
        approval_method=WorkInOfficeRecord.ApprovalMethod.MANAGER_APPROVED,
    )


def post(client, path, body):
    return client.post(path, json.dumps(body), content_type="application/json")


def series_notes():
    return list(WorkIntentionSeries.objects.values_list("note", flat=True))


# Private notes


def test_deleting_the_last_occurrence_removes_the_private_series_note(api, employee):
    first, last = plan(employee, MONDAY, MONDAY + timedelta(days=1))

    assert api.delete(f"/api/v1/planner/{first.pk}/?version=1").status_code == 204
    assert series_notes() == ["Private"]
    assert api.delete(f"/api/v1/planner/{last.pk}/?version=1").status_code == 204
    assert series_notes() == []


def test_replacing_every_occurrence_removes_the_old_series_note(employee):
    plan(employee, MONDAY, MONDAY + timedelta(days=1), note="Old")

    plan(employee, MONDAY, note="New", replace=True)
    assert sorted(series_notes()) == ["New", "Old"]
    plan(employee, MONDAY + timedelta(days=1), note="Newer", replace=True)
    assert sorted(series_notes()) == ["New", "Newer"]


def test_future_edit_removes_an_old_series_that_kept_no_occurrence(employee):
    first, second = plan(employee, MONDAY, MONDAY + timedelta(days=1), note="Old")
    first.delete()

    edit_intention(employee=employee, record_id=second.pk, version=1, scope="future", note="New")

    assert series_notes() == ["New"]


def test_series_delete_removes_a_series_without_elapsed_occurrences(api, employee):
    series = WorkIntentionSeries.objects.create(
        employee=employee,
        location="office",
        commitment="firm",
        note="Private",
        starts_on=PERIOD_START,
        ends_on=MONDAY,
    )
    member = WorkIntentionOccurrence.objects.create(
        employee=employee, date=MONDAY, location="office", commitment="firm", series=series
    )

    deleted = api.delete(f"/api/v1/planner/{member.pk}/?version=1&scope=series&confirm=true")

    assert deleted.status_code == 204
    assert series_notes() == []


def test_purge_removes_orphaned_series_and_keeps_other_planner_data(employee):
    period = FiscalPeriod.objects.get()
    plan(employee, MONDAY)
    later = WorkIntentionSeries.objects.create(
        employee=employee,
        location="home",
        commitment="firm",
        note="Next period",
        starts_on=PERIOD_END + timedelta(days=3),
        ends_on=PERIOD_END + timedelta(days=3),
    )
    WorkIntentionOccurrence.objects.create(
        employee=employee, date=later.starts_on, location="home", commitment="firm", series=later
    )
    WorkIntentionSeries.objects.create(
        employee=employee,
        location="office",
        commitment="firm",
        note="Orphan",
        starts_on=MONDAY,
        ends_on=MONDAY,
    )

    assert purge_intentions_for_period(period) == {"occurrences_purged": 1, "series_purged": 2}
    assert series_notes() == ["Next period"]
    assert WorkIntentionOccurrence.objects.count() == 1


def test_migration_removes_only_orphaned_series(employee):
    plan(employee, MONDAY, note="Still used")
    WorkIntentionSeries.objects.create(
        employee=employee,
        location="office",
        commitment="firm",
        note="Orphan",
        starts_on=MONDAY,
        ends_on=MONDAY,
    )
    migration = importlib.import_module(
        "apps.work_logs.migrations.0011_remove_orphaned_intention_series"
    )

    migration.remove_orphaned_intention_series(apps, None)

    assert series_notes() == ["Still used"]
    assert WorkIntentionOccurrence.objects.count() == 1


# Plan coverage


def test_projection_counts_whole_office_days_and_leaves_verified_ratio_alone(employee):
    # Ten eligible days at 0.60 expect 6.00 office days.
    approve(employee, PERIOD_START)
    WorkIntentionOccurrence.objects.create(
        employee=employee,
        date=PERIOD_START + timedelta(days=1),
        location="office",
        commitment="firm",
    )
    verified = report_for(employee=employee, start_date=PERIOD_START, end_date=TODAY)[
        "ratio_display"
    ]
    plan(employee, MONDAY, MONDAY + timedelta(days=1))
    plan(employee, MONDAY + timedelta(days=2), commitment="flexible")
    plan(employee, MONDAY + timedelta(days=3), location="home")

    result = projection(employee=employee)

    assert result.pop("period") == FiscalPeriod.objects.get()
    assert result == {
        "expected_fraction_sum": "6.00",
        "approved_days": 1,
        "firm_office_days": 2,
        "flexible_office_days": 1,
        "minimum_covered_days": 3,
        "maximum_covered_days": 4,
        "gap_after_maximum": "2.00",
        # Today and Friday 31 July. Past days and the Home day are not open questions.
        "unplanned_eligible_days": 2,
    }
    after = report_for(employee=employee, start_date=PERIOD_START, end_date=TODAY)["ratio_display"]
    assert after == verified


def test_projection_counts_an_approved_and_planned_day_once(employee):
    plan(employee, TODAY)
    approve(employee, TODAY)

    result = projection(employee=employee)

    assert (result["approved_days"], result["firm_office_days"]) == (1, 0)
    assert result["minimum_covered_days"] == 1
    assert result["unplanned_eligible_days"] == 5


def test_projection_gap_never_becomes_negative(employee):
    for offset in range(4):
        approve(employee, PERIOD_START + timedelta(days=offset))
    plan(employee, TODAY, PERIOD_END)

    result = projection(employee=employee)

    assert result["maximum_covered_days"] == 10
    assert result["gap_after_maximum"] == "0"


# Series and period limits


@pytest.fixture
def elapsed_series(employee):
    series = WorkIntentionSeries.objects.create(
        employee=employee,
        location="office",
        commitment="firm",
        note="Old",
        starts_on=TODAY - timedelta(days=1),
        ends_on=MONDAY,
    )
    return [
        WorkIntentionOccurrence.objects.create(
            employee=employee,
            date=day,
            location="office",
            commitment="firm",
            note="Old",
            series=series,
        )
        for day in (TODAY - timedelta(days=1), TODAY, MONDAY)
    ]


def test_whole_series_edit_leaves_elapsed_days_alone(employee, elapsed_series):
    elapsed, today, future = elapsed_series

    updated = edit_intention(
        employee=employee,
        record_id=future.pk,
        version=1,
        scope="series",
        location="home",
        note="New",
    )

    assert [item.pk for item in updated] == [today.pk, future.pk]
    elapsed.refresh_from_db()
    assert (elapsed.location, elapsed.note, elapsed.version) == ("office", "Old", 1)


def test_series_delete_leaves_elapsed_days_alone(api, elapsed_series):
    elapsed, _, future = elapsed_series

    deleted = api.delete(f"/api/v1/planner/{future.pk}/?version=1&scope=series&confirm=true")

    assert deleted.status_code == 204
    assert list(WorkIntentionOccurrence.objects.values_list("pk", flat=True)) == [elapsed.pk]
    assert WorkIntentionSeries.objects.get().ends_on == TODAY - timedelta(days=1)


@pytest.mark.parametrize("scope", ["future", "series"])
def test_elapsed_occurrence_cannot_start_a_bulk_edit(employee, elapsed_series, scope):
    with pytest.raises(ValidationError, match="Elapsed intentions"):
        edit_intention(
            employee=employee,
            record_id=elapsed_series[0].pk,
            version=1,
            scope=scope,
            location="home",
        )


@pytest.mark.parametrize(
    ("start", "end", "message"),
    [
        (
            TODAY - timedelta(days=1),
            TODAY,
            "Intentions must be today or later inside the active fiscal period.",
        ),
        (
            MONDAY,
            PERIOD_END + timedelta(days=1),
            "Intentions must be today or later inside the active fiscal period.",
        ),
        (MONDAY, TODAY, "Start date must not be after end date."),
    ],
)
@pytest.mark.parametrize("path", ["/api/v1/planner/", "/api/v1/planner/preview/"])
def test_start_and_end_limits_return_plain_messages(api, path, start, end, message):
    response = post(
        api,
        path,
        {
            "start_date": start.isoformat(),
            "end_date": end.isoformat(),
            "location": "office",
            "commitment": "firm",
        },
    )

    assert response.status_code == 400
    assert response.json() == {"detail": message}
    assert not WorkIntentionOccurrence.objects.exists()


def test_period_limits_themselves_can_be_planned(employee):
    assert [item.date for item in plan(employee, TODAY)] == [TODAY]
    assert [item.date for item in plan(employee, PERIOD_END)] == [PERIOD_END]


# Input handling


@pytest.mark.parametrize("weekdays", [5, "1", ["a"], [[1]], [7], [-1]])
@pytest.mark.parametrize("path", ["/api/v1/planner/", "/api/v1/planner/preview/"])
def test_malformed_weekdays_are_rejected(api, path, weekdays):
    response = post(
        api,
        path,
        {
            "start_date": MONDAY.isoformat(),
            "location": "office",
            "commitment": "firm",
            "weekdays": weekdays,
        },
    )

    assert response.status_code == 400
    assert "weekdays" in response.json()


def test_replace_false_as_text_keeps_existing_notes(api, employee):
    plan(employee, MONDAY, note="Keep")

    response = post(
        api,
        "/api/v1/planner/",
        {
            "start_date": MONDAY.isoformat(),
            "location": "home",
            "commitment": "firm",
            "replace": "false",
        },
    )

    assert response.json() == {"created": 0}
    assert WorkIntentionOccurrence.objects.get().note == "Keep"


@pytest.mark.parametrize(
    "body",
    [
        {"version": "abc"},
        {"version": 1, "scope": ["one"]},
        {"version": 1, "location": "beach"},
        {"version": 1, "note": ["x"]},
        {"version": 1, "note": "x" * 301},
        [1],
    ],
)
def test_malformed_edits_are_rejected(api, employee, body):
    record = plan(employee, MONDAY)[0]

    response = api.patch(
        f"/api/v1/planner/{record.pk}/", json.dumps(body), content_type="application/json"
    )

    assert response.status_code == 400
    record.refresh_from_db()
    assert (record.version, record.note) == (1, "Private")


def test_preview_and_save_reads_do_not_grow_with_the_range(employee):
    FiscalPeriod.objects.update(end_date=TODAY + timedelta(days=90))
    CompanyHoliday.objects.create(company=employee.company, date=MONDAY, name="Founders")

    def queries(action, days):
        with CaptureQueriesContext(connection) as captured:
            action(TODAY, TODAY + timedelta(days=days))
        return len(captured)

    def preview_range(start, end):
        preview(employee=employee, start=start, end=end)

    def save_range(start, end):
        plan(employee, start, end)
        WorkIntentionSeries.objects.all().delete()

    assert queries(preview_range, 60) == queries(preview_range, 7)
    assert queries(save_range, 60) == queries(save_range, 7)


# Dashboard month and cell actions


@pytest.mark.parametrize("module", ["heatmap", "activity"])
@pytest.mark.parametrize(
    "query", ["year=0", "year=10000", "year=9" + "9" * 30, "month=13", "year=x"]
)
def test_dashboard_rejects_months_that_do_not_exist(api, module, query):
    response = api.get(f"/api/v1/dashboard/{module}/?{query}")

    assert response.status_code == 400
    assert response.json() == {"detail": "year and month must be valid numbers."}


def test_dashboard_last_supported_month_handles_open_ended_leave(api, employee):
    ApprovedLeave.objects.create(employee=employee, effective_from=TODAY)

    assert api.get("/api/v1/dashboard/heatmap/?year=9999&month=12").status_code == 200


def test_heatmap_cells_offer_an_action_or_a_reason(api, employee):
    CompanyHoliday.objects.create(company=employee.company, date=PERIOD_END, name="Founders")
    plan(employee, MONDAY)
    approve(employee, PERIOD_START)

    july = {
        item["date"]: (item["action"], item["unavailable_reason"])
        for item in api.get("/api/v1/dashboard/heatmap/?year=2026&month=7").json()
    }
    august = {
        item["date"]: (item["action"], item["unavailable_reason"])
        for item in api.get("/api/v1/dashboard/heatmap/?year=2026&month=8").json()
    }

    closed = "This work date is closed. Ask HR/admin for an audited override."
    assert july["2026-07-20"] == ("open", None)
    assert july["2026-07-21"] == (None, closed)
    assert july["2026-07-23"] == ("create", None)
    assert july["2026-07-24"] == ("create", None)
    assert july["2026-07-25"] == (None, "Weekend")
    assert july["2026-07-27"] == ("edit_plan", None)
    assert july["2026-07-28"] == ("plan", None)
    assert july["2026-07-31"] == (None, "Public holiday")
    assert august["2026-08-03"] == (None, "This date is outside the active fiscal period.")


def test_heatmap_offers_no_planning_without_an_active_period(api):
    FiscalPeriod.objects.update(state=FiscalPeriod.State.UPCOMING)

    days = api.get("/api/v1/dashboard/heatmap/?year=2026&month=7").json()

    assert "plan" not in {item["action"] for item in days}
