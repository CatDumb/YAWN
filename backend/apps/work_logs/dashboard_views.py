import logging
from calendar import monthrange
from datetime import date, timedelta
from decimal import Decimal

from django.core.exceptions import ValidationError
from drf_spectacular.utils import OpenApiTypes, extend_schema
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.work_logs.models import FiscalPeriod, WorkInOfficeRecord, WorkIntentionOccurrence
from apps.work_logs.planner import active_period, eligibility_reason_map
from apps.work_logs.ratio import ratio_ledger
from apps.work_logs.reports import report_for
from apps.work_logs.services import company_today, eligibility_reason
from apps.work_logs.views import membership_for

logger = logging.getLogger("wio.dashboard")


def heatmap_action(current, *, today, plan_end, record, intention, ineligible_reason):
    """Return the cell action and, when there is none, the reason to show instead."""
    if record:
        return "open", None
    if ineligible_reason:
        return None, ineligible_reason
    if current < today - timedelta(days=1):
        return None, "This work date is closed. Ask HR/admin for an audited override."
    if current <= today:
        return "create", None
    if intention:
        return "edit_plan", None
    if plan_end and current <= plan_end:
        return "plan", None
    return None, "This date is outside the active fiscal period."


def month_dates(request, today):
    """Return every date in the requested month, or None when it is not a real month."""
    try:
        year = int(request.query_params.get("year", today.year))
        month = int(request.query_params.get("month", today.month))
        _, days_in_month = monthrange(year, month)
        return [date(year, month, day) for day in range(1, days_in_month + 1)]
    except (ValueError, OverflowError):
        return None


class DashboardTodayView(APIView):
    @extend_schema(responses=OpenApiTypes.OBJECT)
    def get(self, request):
        employee = membership_for(request.user)
        today = company_today(employee.company)
        record = WorkInOfficeRecord.objects.filter(employee=employee, work_date=today).first()
        attention = WorkInOfficeRecord.objects.filter(
            employee=employee,
            review_state__in=[
                WorkInOfficeRecord.ReviewState.DRAFT,
                WorkInOfficeRecord.ReviewState.REJECTED,
            ],
        ).order_by("-work_date")[:5]
        return Response(
            {
                "date": today,
                "record_id": record.pk if record else None,
                "review_state": record.review_state if record else None,
                "eligibility_reason": eligibility_reason(employee, today),
                "attention": [
                    {"id": item.pk, "date": item.work_date, "state": item.review_state}
                    for item in attention
                ],
            }
        )


class DashboardRatioView(APIView):
    @extend_schema(responses=OpenApiTypes.OBJECT)
    def get(self, request):
        employee = membership_for(request.user)
        today = company_today(employee.company)
        period = FiscalPeriod.objects.filter(
            company=employee.company, start_date__lte=today, end_date__gte=today
        ).first()
        if period is None:
            return Response(
                {
                    "available": False,
                    "message": "No active fiscal period covers today.",
                }
            )
        try:
            report = report_for(employee=employee, start_date=period.start_date, end_date=today)
        except ValidationError as error:
            return Response({"detail": error.messages[0]}, status=400)
        except Exception as error:
            logger.error(
                "dashboard_ratio_failed",
                extra={
                    "error_class": error.__class__.__name__,
                },
            )
            return Response(
                {"detail": "Dashboard ratio is temporarily unavailable. Try again later."},
                status=503,
            )
        remaining = None
        if today < period.end_date:
            try:
                future = ratio_ledger(
                    employee=employee,
                    start_date=today + timedelta(days=1),
                    end_date=period.end_date,
                    as_of_date=period.end_date,
                )
                remaining = sum(1 for day in future["days"] if day.expected_fraction > 0)
            except ValidationError:
                # A future policy gap must not make verified progress unusable.
                remaining = None
            except Exception as error:
                logger.error(
                    "dashboard_future_projection_failed",
                    extra={
                        "error_class": error.__class__.__name__,
                    },
                )
                remaining = None
        balance = report["approved_days"] - report["expected_fraction_sum"]
        return Response(
            {
                "available": True,
                "approved_days": str(report["approved_days"]),
                "self_submitted_days": str(report["self_submitted_days"]),
                "expected_display": report["expected_display"],
                "ratio_display": report["ratio_display"],
                "balance": str(balance.quantize(Decimal("0.01"))),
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
                "remaining_eligible_days": remaining,
                "pending_count": report["pending_count"],
                "pending_assignment_count": report["pending_assignment_count"],
                "period_state": period.derived_state,
                "reconciliation_cutoff": period.reconciliation_cutoff,
                "revision": report["revision"].revision if report["revision"] else None,
                "baseline_included": report["baseline_included"],
            }
        )


class DashboardActivityView(APIView):
    @extend_schema(responses=OpenApiTypes.OBJECT)
    def get(self, request):
        employee = membership_for(request.user)
        today = company_today(employee.company)
        dates = month_dates(request, today)
        if dates is None:
            return Response({"detail": "year and month must be valid numbers."}, status=400)
        records = WorkInOfficeRecord.objects.filter(
            employee=employee, work_date__range=(dates[0], dates[-1])
        ).order_by("-work_date")[:5]
        intentions = WorkIntentionOccurrence.objects.filter(
            employee=employee, date__gte=today
        ).order_by("date")[:5]
        return Response(
            {
                "records": [
                    {"id": item.pk, "date": item.work_date, "state": item.review_state}
                    for item in records
                ],
                "intentions": [
                    {
                        "id": item.pk,
                        "date": item.date,
                        "location": item.location,
                        "commitment": item.commitment,
                    }
                    for item in intentions
                ],
            }
        )


class DashboardHeatmapView(APIView):
    @extend_schema(responses=OpenApiTypes.OBJECT)
    def get(self, request):
        employee = membership_for(request.user)
        today = company_today(employee.company)
        dates = month_dates(request, today)
        if dates is None:
            return Response({"detail": "year and month must be valid numbers."}, status=400)
        records = {
            item.work_date: item
            for item in WorkInOfficeRecord.objects.filter(employee=employee, work_date__in=dates)
        }
        intentions = {
            item.date: item
            for item in WorkIntentionOccurrence.objects.filter(employee=employee, date__in=dates)
        }
        ineligible = eligibility_reason_map(employee, dates)
        try:
            plan_end = active_period(employee).end_date
        except ValidationError:
            plan_end = None
        actions = {
            current: heatmap_action(
                current,
                today=today,
                plan_end=plan_end,
                record=records.get(current),
                intention=intentions.get(current),
                ineligible_reason=ineligible.get(current),
            )
            for current in dates
        }
        return Response(
            [
                {
                    "date": current,
                    "record_id": records[current].pk if current in records else None,
                    "review_state": records[current].review_state if current in records else None,
                    "intention": intentions[current].location if current in intentions else None,
                    "commitment": intentions[current].commitment if current in intentions else None,
                    "ineligible_reason": ineligible.get(current),
                    "unavailable_reason": actions[current][1],
                    "action": actions[current][0],
                }
                for current in dates
            ]
        )
