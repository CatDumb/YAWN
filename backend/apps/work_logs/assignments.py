"""HR/admin changes to who manages whom. Claims already waiting keep their owner."""

from datetime import timedelta

from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Q

from apps.accounts.models import Company, CompanyMembership, ManagerAssignment, User
from apps.audit.models import AuditEvent
from apps.work_logs.approvals import _locked_actor_scope
from apps.work_logs.services import company_today


def _lock_scope(*, hr, member_ids):
    """Lock company, then users by key, as claims and membership changes do."""
    Company.objects.select_for_update().get(pk=hr.company_id)
    user_ids = CompanyMembership.objects.filter(pk__in=[hr.pk, *member_ids]).values("user_id")
    # Role and activity changes lock the user first, so this also freezes both.
    list(User.objects.select_for_update().filter(pk__in=user_ids).order_by("pk"))
    return _locked_actor_scope(
        membership=hr, role=CompanyMembership.Role.HR_ADMIN, label="HR/admin"
    )


def _audit(*, hr, event_type, assignment, assignment_id=None, **metadata):
    AuditEvent.objects.create(
        actor=hr.user,
        event_type=event_type,
        target_type="accounts.ManagerAssignment",
        target_id=str(assignment_id or assignment.pk),
        metadata={
            "company_id": hr.company_id,
            "employee_id": assignment.employee_id,
            "manager_id": assignment.manager_id,
            "effective_from": assignment.effective_from.isoformat(),
            "effective_to": assignment.effective_to and assignment.effective_to.isoformat(),
            **metadata,
        },
    )


def _set_end(*, hr, assignment, effective_to):
    previous = assignment.effective_to
    assignment.effective_to = effective_to
    assignment.save()
    _audit(
        hr=hr,
        event_type="accounts.manager_assignment_ended",
        assignment=assignment,
        previous_effective_to=previous and previous.isoformat(),
    )


@transaction.atomic
def assign_manager(*, hr, employee_id, manager_id, effective_from, replaces):
    """Start an open-ended assignment and end the one in effect the day before."""
    hr = _lock_scope(hr=hr, member_ids=[employee_id, manager_id])
    active = CompanyMembership.objects.filter(
        company_id=hr.company_id, is_active=True, user__is_active=True
    )
    employee = active.filter(pk=employee_id).first()
    if employee is None:
        raise ValidationError("Choose an active employee in the same company.")
    manager = active.filter(pk=manager_id, role=CompanyMembership.Role.MANAGER).first()
    if manager is None:
        raise ValidationError("Choose an active manager in the same company.")
    today = company_today(hr.company)
    if effective_from < today:
        raise ValidationError("Manager assignments must start today or later.")
    later = list(
        ManagerAssignment.objects.filter(employee=employee, is_active=True)
        .filter(Q(effective_to__isnull=True) | Q(effective_to__gte=effective_from))
        .order_by("effective_from", "pk")
    )
    replaced = next((item for item in later if item.effective_from <= effective_from), None)
    if (replaced and replaced.pk) != replaces:
        raise RuntimeError("stale")
    if any(item.effective_from > effective_from for item in later):
        raise ValidationError("A later assignment already exists. Cancel it first.")
    if replaced:
        if replaced.manager_id == manager.pk:
            raise ValidationError("Choose a different manager for reassignment.")
        # A started assignment stays in force through today, so its successor starts tomorrow.
        if effective_from == today:
            raise ValidationError(
                "The current manager stays for today. Choose tomorrow or a later date."
            )
        if replaced.effective_from == effective_from:
            raise ValidationError(
                "An assignment already starts on this date. Choose a later date or cancel it first."
            )
        _set_end(hr=hr, assignment=replaced, effective_to=effective_from - timedelta(days=1))
    assignment = ManagerAssignment.objects.create(
        employee=employee, manager=manager, effective_from=effective_from
    )
    _audit(hr=hr, event_type="accounts.manager_assigned", assignment=assignment)
    return assignment


def _locked_assignment(*, hr, assignment):
    hr = _lock_scope(hr=hr, member_ids=[assignment.employee_id])
    current = ManagerAssignment.objects.filter(
        pk=assignment.pk, employee__company_id=hr.company_id, is_active=True
    ).first()
    if current is None:
        raise RuntimeError("stale")
    return hr, current


@transaction.atomic
def end_assignment(*, hr, assignment, effective_to, previous_effective_to):
    hr, assignment = _locked_assignment(hr=hr, assignment=assignment)
    if assignment.effective_to != previous_effective_to:
        raise RuntimeError("stale")
    if effective_to < company_today(hr.company):
        raise ValidationError("Manager assignments must end today or later.")
    if effective_to != assignment.effective_to:
        _set_end(hr=hr, assignment=assignment, effective_to=effective_to)
    return assignment


@transaction.atomic
def cancel_assignment(*, hr, assignment):
    """Remove an assignment that has not started. The previous one keeps its end date."""
    hr, assignment = _locked_assignment(hr=hr, assignment=assignment)
    if assignment.effective_from <= company_today(hr.company):
        raise ValidationError("Started assignments cannot be cancelled. End it instead.")
    assignment_id = assignment.pk
    assignment.delete()
    _audit(
        hr=hr,
        event_type="accounts.manager_assignment_cancelled",
        assignment=assignment,
        assignment_id=assignment_id,
    )
