"""Persist due fiscal-period lifecycle transitions."""

from datetime import timedelta
from zoneinfo import ZoneInfo

from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from apps.accounts.models import Company, CompanyMembership
from apps.audit.models import AuditEvent
from apps.work_logs.models import (
    EmployeeBaseLocationAssignment,
    FiscalPeriod,
    Project,
    ProjectBaseLocationAssignment,
    ProjectStatusRule,
    set_current_base_location,
)


def _due_state(period: FiscalPeriod, *, at):
    local_day = timezone.localtime(at, ZoneInfo(period.company.timezone)).date()
    if local_day < period.start_date:
        return FiscalPeriod.State.UPCOMING
    if local_day <= period.end_date:
        return FiscalPeriod.State.ACTIVE
    return FiscalPeriod.State.RECONCILIATION


def _persist_state(period: FiscalPeriod, state: str):
    previous = period.state
    period.state = state
    period.save(update_fields=["state", "updated_at"])
    AuditEvent.objects.create(
        event_type="work_logs.period_state_advanced",
        target_type="work_logs.FiscalPeriod",
        target_id=str(period.pk),
        metadata={"from": previous, "to": state},
    )


def validate_period_policy_coverage(period: FiscalPeriod):
    """Require continuous rule coverage for every derived assignment status."""
    for status in ProjectStatusRule.AssignmentStatus.values:
        rules = list(
            ProjectStatusRule.objects.filter(
                company=period.company,
                assignment_status=status,
                effective_from__lte=period.end_date,
            )
            .filter(Q(effective_to__isnull=True) | Q(effective_to__gte=period.start_date))
            .order_by("effective_from", "pk")
        )
        cursor = period.start_date
        previous_end = None
        for rule in rules:
            if previous_end is not None and rule.effective_from <= previous_end:
                raise ValidationError(
                    f"Overlapping {status} policy coverage for fiscal period {period.name}."
                )
            if rule.effective_from > cursor:
                break
            covered_through = rule.effective_to or period.end_date
            previous_end = covered_through
            cursor = max(cursor, covered_through + timedelta(days=1))
            if cursor > period.end_date:
                break
        if cursor <= period.end_date:
            raise ValidationError(
                f"Incomplete {status} policy coverage for fiscal period {period.name}."
            )


@transaction.atomic
def synchronize_current_base_locations(*, at=None, company=None):
    """Apply dated locations that are now in effect to the current-location fallback."""
    at = at or timezone.now()
    changed = 0
    companies = Company.objects.select_for_update().filter(is_active=True).order_by("pk")
    if company is not None:
        companies = companies.filter(pk=company.pk)
    for locked_company in list(companies):
        local_day = timezone.localtime(at, ZoneInfo(locked_company.timezone)).date()
        for owner_model, history in (
            (CompanyMembership, EmployeeBaseLocationAssignment),
            (Project, ProjectBaseLocationAssignment),
        ):
            field = history.location_owner
            current = history.objects.filter(
                Q(effective_to__isnull=True) | Q(effective_to__gte=local_day),
                effective_from__lte=local_day,
                **{f"{field}__company": locked_company},
            )
            owners = {
                owner.pk: owner
                for owner in owner_model.objects.select_for_update()
                .filter(pk__in=current.values(field))
                .order_by("pk")
            }
            for version in current.order_by(field, "-effective_from", "-pk"):
                owner = owners.pop(getattr(version, f"{field}_id"), None)
                if owner is not None:
                    changed += set_current_base_location(owner, version)
    return changed


@transaction.atomic
def advance_fiscal_period_states(*, at=None, company=None):
    """Advance non-final periods, of one company or all, to their date-derived state."""
    at = at or timezone.now()
    open_periods = FiscalPeriod.objects.exclude(state=FiscalPeriod.State.FINAL)
    if company is not None:
        open_periods = open_periods.filter(company=company)
    company_ids = open_periods.values_list("company_id", flat=True).distinct()
    list(Company.objects.select_for_update().filter(pk__in=company_ids).order_by("pk"))
    periods = list(open_periods.select_for_update().select_related("company"))
    due = [(period, _due_state(period, at=at)) for period in periods]
    for period, state in due:
        if state == FiscalPeriod.State.ACTIVE:
            validate_period_policy_coverage(period)
    changes = [(period, state) for period, state in due if period.state != state]

    # Release any old Active row before promoting its successor so the partial
    # unique constraint remains valid throughout the transaction.
    for period, state in changes:
        if period.state == FiscalPeriod.State.ACTIVE and state != FiscalPeriod.State.ACTIVE:
            _persist_state(period, state)
    for period, state in changes:
        if period.state != state:
            _persist_state(period, state)
    synchronize_current_base_locations(at=at, company=company)
    return len(changes)
