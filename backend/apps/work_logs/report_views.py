import logging
from datetime import date
from decimal import ROUND_DOWN, Decimal

from django.core.exceptions import ValidationError
from drf_spectacular.utils import OpenApiTypes, extend_schema
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.work_logs.models import FiscalPeriod
from apps.work_logs.reports import (
    corrected_revision,
    csv_response,
    period_for,
    remaining_eligible_days,
    report_for,
)
from apps.work_logs.services import company_today
from apps.work_logs.views import membership_for

logger = logging.getLogger("wio.reports")


def selected_range(request, membership):
    today = company_today(membership.company)
    if "start_date" not in request.query_params and "end_date" not in request.query_params:
        period = period_for(membership.company, today)
        return period.start_date, min(today, period.end_date)
    if "start_date" not in request.query_params or "end_date" not in request.query_params:
        raise ValidationError("Report range requires both start_date and end_date.")
    try:
        return (
            date.fromisoformat(request.query_params["start_date"]),
            date.fromisoformat(request.query_params["end_date"]),
        )
    except ValueError as error:
        raise ValidationError("Report dates must use ISO format YYYY-MM-DD.") from error


def selectable_periods(company):
    periods = FiscalPeriod.objects.filter(
        company=company, start_date__lte=company_today(company)
    ).select_related("company")
    return [
        {
            "id": period.pk,
            "name": period.name,
            "state": period.derived_state,
            "start_date": period.start_date,
            "end_date": period.end_date,
        }
        for period in periods
    ]


def error_detail(error):
    return error.messages[0] if hasattr(error, "messages") else str(error)


def safe_failure_response(message, *, event_type, error):
    logger.error(
        event_type,
        extra={
            "error_class": error.__class__.__name__,
        },
    )
    return Response({"detail": message}, status=503)


class ReportView(APIView):
    @extend_schema(responses=OpenApiTypes.OBJECT)
    def get(self, request):
        membership = membership_for(request.user)
        try:
            start, end = selected_range(request, membership)
            report = report_for(employee=membership, start_date=start, end_date=end)
            remaining = remaining_eligible_days(membership, report["period"])
        except ValidationError as error:
            # The period list lets the client offer another period when this one has no report.
            return Response(
                {
                    "detail": error_detail(error),
                    "periods": selectable_periods(membership.company),
                },
                status=400,
            )
        except Exception as error:
            return safe_failure_response(
                "Report is temporarily unavailable. Try again later.",
                event_type="report_generation_failed",
                error=error,
            )
        return Response(
            {
                "approved_days": str(report["approved_days"]),
                "self_submitted_days": str(report["self_submitted_days"]),
                "expected_fraction_sum": str(report["expected_fraction_sum"]),
                "expected_display": report["expected_display"],
                "balance": str(
                    (report["approved_days"] - report["expected_fraction_sum"]).quantize(
                        Decimal("0.01")
                    )
                ),
                "percentage": str(report["percentage"])
                if report["percentage"] is not None
                else None,
                "unrounded_percentage": str(
                    (report["ratio"] * 100).quantize(Decimal("0.000001"), rounding=ROUND_DOWN)
                )
                if report["ratio"] is not None
                else None,
                "self_submitted_ratio_display": report["self_submitted_ratio_display"],
                "self_submitted_percentage": str(report["self_submitted_percentage"])
                if report["self_submitted_percentage"] is not None
                else None,
                "self_submitted_balance": str(
                    (report["self_submitted_days"] - report["expected_fraction_sum"]).quantize(
                        Decimal("0.01")
                    )
                ),
                "self_approval_applies": False,
                "ratio_display": report["ratio_display"],
                "pending_count": report["pending_count"],
                "pending_assignment_count": report["pending_assignment_count"],
                "remaining_eligible_days": remaining,
                "company_date": company_today(membership.company),
                "timezone": membership.company.timezone,
                "periods": selectable_periods(membership.company),
                "period_id": report["period"].pk,
                "period_state": report["period"].derived_state,
                "reconciliation_cutoff": report["period"].reconciliation_cutoff,
                "revision": report["revision"].revision if report["revision"] else None,
                "corrects_revision": corrected_revision(report),
                "baseline_included": report["baseline_included"],
                "start_date": start,
                "end_date": end,
                "ledger": report["ledger"],
            }
        )


class ReportCSVView(APIView):
    @extend_schema(responses=OpenApiTypes.BINARY)
    def get(self, request):
        membership = membership_for(request.user)
        try:
            start, end = selected_range(request, membership)
            report = report_for(employee=membership, start_date=start, end_date=end)
            return csv_response(
                report,
                start_date=start,
                end_date=end,
                language=request.query_params.get("language", "en"),
            )
        except ValidationError as error:
            return Response({"detail": error_detail(error)}, status=400)
        except Exception as error:
            return safe_failure_response(
                "Report export is temporarily unavailable. Try again later.",
                event_type="report_export_failed",
                error=error,
            )
