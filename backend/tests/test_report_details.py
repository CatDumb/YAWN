import csv
from datetime import date, timedelta
from decimal import Decimal
from io import StringIO
from types import SimpleNamespace

import pytest
from django.test import override_settings

from apps.accounts.models import Company, CompanyMembership, User
from apps.work_logs.models import (
    CompanyHoliday,
    FinalizedLedgerRevision,
    FiscalPeriod,
    ProjectStatusRule,
    WorkInOfficeRecord,
)
from apps.work_logs.reports import csv_response, freeze_period_ledgers, report_for

FRIDAY = date(2026, 7, 24)  # company date frozen by conftest


@pytest.fixture
def employee(db):
    company = Company.objects.create(name="Yawn", slug="yawn", timezone="Asia/Ho_Chi_Minh")
    ProjectStatusRule.objects.create(
        company=company,
        assignment_status=ProjectStatusRule.AssignmentStatus.BENCHED,
        effective_from=date(2025, 1, 1),
        expected_fraction=Decimal("0.60"),
    )
    return CompanyMembership.objects.create(
        user=User.objects.create_user(email="employee@example.com"), company=company
    )


def period(employee, name, start, end, state=FiscalPeriod.State.ACTIVE):
    return FiscalPeriod.objects.create(
        company=employee.company, name=name, start_date=start, end_date=end, state=state
    )


def csv_rows(response):
    return list(csv.reader(StringIO(response.content.decode("utf-8-sig"))))


def test_report_explains_period_remaining_days_and_rounding(client, employee):
    current = period(employee, "July", date(2026, 7, 20), date(2026, 7, 31))
    period(employee, "June", date(2026, 6, 1), date(2026, 6, 30), FiscalPeriod.State.RECONCILIATION)
    period(employee, "August", date(2026, 8, 1), date(2026, 8, 31), FiscalPeriod.State.UPCOMING)
    CompanyHoliday.objects.create(
        company=employee.company, date=date(2026, 7, 27), name="Company day"
    )
    WorkInOfficeRecord.objects.create(
        employee=employee,
        work_date=date(2026, 7, 20),
        location_choice=WorkInOfficeRecord.LocationChoice.IN_OFFICE,
        review_state=WorkInOfficeRecord.ReviewState.APPROVED,
        approval_method=WorkInOfficeRecord.ApprovalMethod.MANAGER_APPROVED,
    )
    client.force_login(employee.user)

    body = client.get("/api/v1/reports/").json()

    assert (body["start_date"], body["end_date"]) == ("2026-07-20", "2026-07-24")
    assert body["company_date"] == "2026-07-24"
    assert body["timezone"] == "Asia/Ho_Chi_Minh"
    assert body["period_id"] == current.pk
    assert body["reconciliation_cutoff"].startswith("2026-08-14")
    assert body["corrects_revision"] is None
    # 28, 29, 30 and 31 July; the 27th is a holiday.
    assert body["remaining_eligible_days"] == 4
    assert body["unrounded_percentage"] == "33.333333"
    assert body["percentage"] == "33.34"
    assert [(item["name"], item["state"]) for item in body["periods"]] == [
        ("July", "active"),
        ("June", "reconciliation"),
    ]


def test_report_offers_other_periods_when_none_covers_today(client, employee):
    period(employee, "June", date(2026, 6, 1), date(2026, 6, 30), FiscalPeriod.State.RECONCILIATION)
    client.force_login(employee.user)

    response = client.get("/api/v1/reports/")

    assert response.status_code == 400
    assert [item["name"] for item in response.json()["periods"]] == ["June"]


def test_report_remaining_days_survive_a_future_policy_gap(client, employee):
    period(employee, "July", date(2026, 7, 20), date(2026, 7, 31))
    ProjectStatusRule.objects.filter(company=employee.company).update(effective_to=FRIDAY)
    client.force_login(employee.user)

    assert client.get("/api/v1/reports/").json()["remaining_eligible_days"] is None


@override_settings(TIME_ZONE="UTC")
def test_report_counts_the_company_day_not_the_server_day(client, employee):
    # 17:30 UTC on 23 July is already 24 July for the company.
    period(employee, "July", date(2026, 7, 20), date(2026, 7, 31))
    client.force_login(employee.user)

    body = client.get("/api/v1/reports/").json()

    assert body["end_date"] == "2026-07-24"
    assert body["expected_fraction_sum"] == "3.00"


def test_corrected_final_report_names_the_revision_it_corrects(client, employee):
    final = period(
        employee, "June", date(2026, 6, 1), date(2026, 6, 30), FiscalPeriod.State.RECONCILIATION
    )
    freeze_period_ledgers(final)
    first = FinalizedLedgerRevision.objects.get(period=final)
    FinalizedLedgerRevision.objects.create(
        period=final, employee=employee, revision=2, predecessor=first, ledger=first.ledger
    )
    FiscalPeriod.objects.filter(pk=final.pk).update(state=FiscalPeriod.State.FINAL)
    client.force_login(employee.user)
    query = "?start_date=2026-06-01&end_date=2026-06-30"

    body = client.get(f"/api/v1/reports/{query}").json()
    rows = csv_rows(client.get(f"/api/v1/reports/csv/{query}"))

    assert (body["revision"], body["corrects_revision"]) == (2, 1)
    assert body["remaining_eligible_days"] == 0
    assert ["Correction", "Corrects revision 1"] in rows


def test_csv_and_page_show_the_same_period_state(client, employee):
    # The stored state lags until the daily job runs.
    period(employee, "June", date(2026, 6, 1), date(2026, 6, 30), FiscalPeriod.State.ACTIVE)
    client.force_login(employee.user)
    query = "?start_date=2026-06-01&end_date=2026-06-30"

    assert client.get(f"/api/v1/reports/{query}").json()["period_state"] == "reconciliation"
    rows = csv_rows(client.get(f"/api/v1/reports/csv/{query}"))
    assert ["Period state", "Reconciliation"] in rows


def test_csv_lists_every_day_with_assignment_rule_and_location(employee):
    period(employee, "July", date(2026, 7, 1), date(2026, 7, 31))
    WorkInOfficeRecord.objects.create(
        employee=employee,
        work_date=date(2026, 7, 22),
        location_choice=WorkInOfficeRecord.LocationChoice.NOT_IN_OFFICE,
        review_state=WorkInOfficeRecord.ReviewState.NOT_REQUIRED,
    )
    rule = ProjectStatusRule.objects.get()
    start, end = date(2026, 7, 1), FRIDAY
    report = report_for(employee=employee, start_date=start, end_date=end)

    rows = csv_rows(csv_response(report, start_date=start, end_date=end, language="vi"))

    header = next(index for index, row in enumerate(rows) if row[0] == "Ngày")
    assert rows[header][-3:] == ["Tình trạng phân công", "Phiên bản quy tắc", "Địa điểm làm việc"]
    ledger = {row[0]: row for row in rows[header + 1 :]}
    assert list(ledger) == [
        (start + timedelta(days=offset)).isoformat() for offset in range((end - start).days + 1)
    ]
    assert ledger["2026-07-22"][-3:] == ["benched", str(rule.pk), "not_in_office"]
    assert ledger["2026-07-04"][2] == "Cuối tuần"
    assert ["Hiệu chỉnh", "Không"] in rows


@pytest.mark.parametrize("prefix", ["=", "+", "-", "@", "\t=", "\r=", "\n="])
def test_csv_neutralizes_spreadsheet_formulas(prefix):
    report = {
        "period": SimpleNamespace(name=f"{prefix}1+1", pk=1, derived_state="active"),
        "revision": None,
        "ledger": [],
    }

    rows = csv_rows(csv_response(report, start_date=FRIDAY, end_date=FRIDAY))

    assert rows[0][1].startswith("'")
