import csv
from datetime import date, timedelta
from io import StringIO

from django.core.exceptions import ValidationError
from django.db.models import Q
from django.http import HttpResponse
from django.utils import timezone

from apps.work_logs.models import (
    EmployeeBaseLocationAssignment,
    EmployeeProjectAssignment,
    FinalizedLedgerRevision,
    FiscalPeriod,
    ProjectBaseLocationAssignment,
    WioTransitionBaseline,
    WorkInOfficeRecord,
)
from apps.work_logs.ratio import calculate_ratio, ratio_ledger
from apps.work_logs.services import company_today

CSV_COPY = {
    "en": {
        "headers": [
            "Date",
            "Eligible",
            "Reason",
            "Expected fraction",
            "Approved credit",
            "Self-submitted credit",
            "Review state",
            "Approval method",
            "Source",
            "Assignment status",
            "Rule version",
            "Work location",
        ],
        "period": "Fiscal period",
        "period_id": "Fiscal period ID",
        "period_state": "Period state",
        "range": "Range",
        "range_separator": "to",
        "revision": "Revision",
        "live": "live",
        "correction": "Correction",
        "corrects": "Corrects revision {revision}",
        "reasons": {},
        "true": "Yes",
        "false": "No",
        "states": {
            FiscalPeriod.State.UPCOMING: "Upcoming",
            FiscalPeriod.State.ACTIVE: "Active",
            FiscalPeriod.State.RECONCILIATION: "Reconciliation",
            FiscalPeriod.State.FINAL: "Final",
        },
    },
    "vi": {
        "headers": [
            "Ngày",
            "Đủ điều kiện",
            "Lý do",
            "Phần kỳ vọng",
            "Tín dụng đã duyệt",
            "Tín dụng tự khai báo",
            "Trạng thái duyệt",
            "Phương thức duyệt",
            "Nguồn",
            "Tình trạng phân công",
            "Phiên bản quy tắc",
            "Địa điểm làm việc",
        ],
        "period": "Kỳ tài chính",
        "period_id": "ID kỳ tài chính",
        "period_state": "Trạng thái kỳ",
        "range": "Khoảng ngày",
        "range_separator": "đến",
        "revision": "Bản chốt",
        "live": "đang tính",
        "correction": "Hiệu chỉnh",
        "corrects": "Hiệu chỉnh bản chốt {revision}",
        "reasons": {
            "Weekend": "Cuối tuần",
            "Public holiday": "Ngày nghỉ lễ",
            "Approved leave": "Nghỉ phép đã duyệt",
            "Approved remote-work exception": "Ngoại lệ làm việc từ xa đã duyệt",
            "Legacy carry-forward": "Số dư chuyển từ hệ thống cũ",
        },
        "true": "Có",
        "false": "Không",
        "states": {
            FiscalPeriod.State.UPCOMING: "Sắp tới",
            FiscalPeriod.State.ACTIVE: "Đang hoạt động",
            FiscalPeriod.State.RECONCILIATION: "Đang đối soát",
            FiscalPeriod.State.FINAL: "Đã chốt",
        },
    },
}


def period_for(company, day: date):
    period = FiscalPeriod.objects.filter(
        company=company, start_date__lte=day, end_date__gte=day
    ).first()
    if period is None:
        raise ValidationError("Selected range must be inside one fiscal period.")
    return period


def _as_json_day(day, record=None):
    return {
        "date": day.date.isoformat(),
        "eligible": day.eligible,
        "reason": day.reason,
        "assignment_status": day.assignment_status,
        "rule_version": day.rule_version,
        "expected_fraction": str(day.expected_fraction),
        "approval_credit": str(day.approval_credit),
        "self_submitted_credit": str(day.self_submitted_credit),
        "review_state": record.review_state if record else None,
        "approval_method": record.approval_method if record else None,
        "location_choice": record.location_choice if record else None,
        "source": day.source,
    }


def report_for(*, employee, start_date, end_date):
    if start_date > end_date:
        raise ValidationError("Start date must not be after end date.")
    period = period_for(employee.company, start_date)
    if end_date > period.end_date:
        raise ValidationError("Cross-period calculations are not supported.")
    baseline = WioTransitionBaseline.objects.filter(employee=employee).first()
    if baseline and end_date < baseline.cutoff_date:
        raise ValidationError("Legacy daily history is unavailable before the transition cutoff.")
    revision = None
    frozen_rows_by_date = None
    if period.state == FiscalPeriod.State.FINAL:
        revision = (
            FinalizedLedgerRevision.objects.filter(period=period, employee=employee)
            .select_related("predecessor")
            .order_by("-revision")
            .first()
        )
        if revision is None:
            raise ValidationError("Finalized report revision is unavailable.")
        rows = [
            row
            for row in revision.ledger
            if start_date.isoformat() <= row["date"] <= end_date.isoformat()
        ]
        frozen_rows_by_date = {date.fromisoformat(row["date"]): row for row in rows}
        from decimal import Decimal

        from apps.work_logs.ratio import LedgerDay

        result = calculate_ratio(
            [
                LedgerDay(
                    date=date.fromisoformat(row["date"]),
                    eligible=row["eligible"],
                    reason=row["reason"],
                    assignment_status=row["assignment_status"],
                    rule_version=row["rule_version"],
                    expected_fraction=Decimal(row["expected_fraction"]),
                    approval_credit=Decimal(row["approval_credit"]),
                    self_submitted_credit=Decimal(
                        row.get(
                            "self_submitted_credit",
                            row["approval_credit"]
                            if row.get("source") == "legacy_carry_forward"
                            else "1"
                            if row.get("review_state")
                            in {
                                "pending",
                                "pending_assignment",
                                "approved",
                                "rejected",
                                "expired_pending",
                            }
                            else "0",
                        )
                    ),
                    source=row.get("source", "daily"),
                )
                for row in rows
            ]
        )
    else:
        result = ratio_ledger(
            employee=employee,
            start_date=start_date,
            end_date=end_date,
            as_of_date=min(company_today(employee.company), end_date),
        )
    pending = WorkInOfficeRecord.objects.filter(
        employee=employee,
        work_date__range=(start_date, end_date),
        review_state=WorkInOfficeRecord.ReviewState.PENDING,
    ).count()
    pending_assignment = WorkInOfficeRecord.objects.filter(
        employee=employee,
        work_date__range=(start_date, end_date),
        review_state=WorkInOfficeRecord.ReviewState.PENDING_ASSIGNMENT,
    ).count()
    records = {}
    if frozen_rows_by_date is None:
        records = {
            item.work_date: item
            for item in WorkInOfficeRecord.objects.filter(
                employee=employee, work_date__range=(start_date, end_date)
            )
        }
    ledger = []
    for day in result["days"]:
        row = (
            dict(frozen_rows_by_date[day.date])
            if frozen_rows_by_date is not None
            else _as_json_day(day, records.get(day.date))
        )
        row.setdefault("source", "daily")
        row.setdefault("approval_method", None)
        row.setdefault("self_submitted_credit", str(day.self_submitted_credit))
        ledger.append(row)
    return {
        **result,
        "period": period,
        "revision": revision,
        "pending_count": pending,
        "pending_assignment_count": pending_assignment,
        "ledger": ledger,
        "baseline_included": bool(baseline and start_date <= baseline.cutoff_date <= end_date),
    }


def remaining_eligible_days(employee, period):
    """Eligible days after today in this period, or None when future policy is incomplete."""
    if period.state == FiscalPeriod.State.FINAL:
        return 0
    start = max(company_today(employee.company) + timedelta(days=1), period.start_date)
    if start > period.end_date:
        return 0
    try:
        future = ratio_ledger(
            employee=employee,
            start_date=start,
            end_date=period.end_date,
            as_of_date=period.end_date,
        )
    except ValidationError:
        return None
    return sum(1 for day in future["days"] if day.expected_fraction > 0)


def corrected_revision(report):
    predecessor = report["revision"].predecessor if report["revision"] else None
    return predecessor.revision if predecessor else None


def csv_response(report, *, start_date, end_date, language="en"):
    response = HttpResponse(content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = "attachment; filename=work-in-office-report.csv"
    output = StringIO()
    writer = csv.writer(output)
    copy = CSV_COPY.get(language, CSV_COPY["en"])

    def safe(value):
        text = str(value or "")
        return f"'{text}" if text[:1] in {"=", "+", "-", "@", "\t", "\r", "\n"} else text

    def reason(value):
        return "; ".join(copy["reasons"].get(part, part) for part in (value or "").split("; "))

    state = copy["states"].get(report["period"].derived_state, report["period"].derived_state)
    writer.writerow([copy["period"], safe(report["period"].name)])
    writer.writerow([copy["period_id"], report["period"].pk])
    writer.writerow([copy["period_state"], safe(state)])
    writer.writerow(
        [
            copy["range"],
            f"{start_date.isoformat()} {copy['range_separator']} {end_date.isoformat()}",
        ]
    )
    revision = report["revision"].revision if report["revision"] else copy["live"]
    writer.writerow([copy["revision"], safe(revision)])
    corrects = corrected_revision(report)
    writer.writerow(
        [
            copy["correction"],
            copy["corrects"].format(revision=corrects) if corrects else copy["false"],
        ]
    )
    writer.writerow(copy["headers"])
    for row in report["ledger"]:
        writer.writerow(
            [
                safe(row["date"]),
                copy["true"] if row["eligible"] else copy["false"],
                safe(reason(row["reason"])),
                safe(row["expected_fraction"]),
                safe(row["approval_credit"]),
                safe(row.get("self_submitted_credit", row["approval_credit"])),
                safe(row.get("review_state")),
                safe(row.get("approval_method")),
                safe(row.get("source", "daily")),
                safe(row.get("assignment_status")),
                safe(row.get("rule_version")),
                safe(row.get("location_choice")),
            ]
        )
    response.write("\ufeff" + output.getvalue())
    return response


def _ledger_input_versions(*, employee, period, days, records):
    """Identify the dated inputs behind a frozen ledger, without private content."""

    def overlapping(queryset):
        return queryset.filter(effective_from__lte=period.end_date).filter(
            Q(effective_to__isnull=True) | Q(effective_to__gte=period.start_date)
        )

    def ids(queryset):
        return list(queryset.order_by("pk").values_list("pk", flat=True))

    assignments = overlapping(EmployeeProjectAssignment.objects.filter(employee=employee))
    baseline = WioTransitionBaseline.objects.filter(employee=employee, period=period).first()
    return {
        "project_assignments": ids(assignments),
        "employee_base_locations": ids(
            overlapping(EmployeeBaseLocationAssignment.objects.filter(employee=employee))
        ),
        "project_base_locations": ids(
            overlapping(
                ProjectBaseLocationAssignment.objects.filter(
                    project__in=assignments.values("project")
                )
            )
        ),
        "policy_rules": sorted({day.rule_version for day in days if day.rule_version}),
        "record_versions": {str(record.pk): record.version for record in records},
        "transition_baseline": (
            {"id": baseline.pk, "version": baseline.version} if baseline else None
        ),
    }


def freeze_period_ledgers(period):
    """Finalization step: freeze one complete, reproducible ledger per employee."""
    # Inactive members too: their report must still work if they are reactivated later.
    employees = period.company.memberships.all()
    created = 0
    skipped = []
    correction_token = period.reopened_at.isoformat() if period.reopened_at else None
    for employee in employees:
        latest = (
            FinalizedLedgerRevision.objects.filter(period=period, employee=employee)
            .order_by("-revision")
            .first()
        )
        if latest and correction_token is None:
            continue
        if latest and latest.input_versions.get("correction_reopened_at") == correction_token:
            continue
        records = {
            item.work_date: item
            for item in WorkInOfficeRecord.objects.filter(
                employee=employee,
                work_date__range=(period.start_date, period.end_date),
            )
        }
        try:
            result = ratio_ledger(
                employee=employee,
                start_date=period.start_date,
                end_date=period.end_date,
                as_of_date=period.end_date,
            )
        except ValidationError:
            if employee.is_active:
                raise
            skipped.append(employee.pk)
            continue
        input_versions = {
            "frozen_at": timezone.now().isoformat(),
            **_ledger_input_versions(
                employee=employee,
                period=period,
                days=result["days"],
                records=records.values(),
            ),
        }
        if correction_token:
            input_versions["correction_reopened_at"] = correction_token
            if latest:
                input_versions["predecessor_revision"] = latest.revision
        FinalizedLedgerRevision.objects.create(
            period=period,
            employee=employee,
            revision=latest.revision + 1 if latest else 1,
            predecessor=latest if correction_token else None,
            summary={
                "approved_days": str(result["approved_days"]),
                "self_submitted_days": str(result["self_submitted_days"]),
                "expected_fraction_sum": str(result["expected_fraction_sum"]),
                "percentage": str(result["percentage"])
                if result["percentage"] is not None
                else None,
            },
            ledger=[_as_json_day(day, records.get(day.date)) for day in result["days"]],
            input_versions=input_versions,
        )
        created += 1
    metadata = {"revisions_created": created}
    if skipped:
        metadata["skipped_inactive_membership_ids"] = skipped
    return metadata
