import logging
from datetime import timedelta

from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.mail import send_mail
from django.db import transaction
from django.db.models import CharField, Exists, OuterRef, Subquery
from django.db.models.functions import Cast

from apps.accounts.models import CompanyMembership, User, UserPreference
from apps.accounts.services import localized_email, saved_language
from apps.audit.models import AuditEvent
from apps.common.text import fold_text
from apps.work_logs.models import FiscalPeriod, WorkInOfficeRecord
from apps.work_logs.services import (
    audit_record,
    current_time,
    lock_wio_period,
    reject_record,
)

logger = logging.getLogger("wio.approvals")
RECORD_TARGET = "work_logs.WorkInOfficeRecord"
DECISION_EVENTS = {
    "approved": "work_logs.record_approved",
    "rejected": "work_logs.record_rejected",
}
# Events after which an earlier decision on the same record no longer stands.
DECISION_ENDING_EVENTS = (
    "work_logs.approval_undone",
    "work_logs.approval_reversed_by_admin",
    "work_logs.record_resubmitted",
    "work_logs.record_rejection_corrected_not_in_office",
)


class RejectionEmailDeliveryError(Exception):
    """Raised when rejection notification cannot be delivered."""


REJECTION_EMAIL = {
    UserPreference.Language.ENGLISH: (
        "Your work-in-office record needs correction",
        "Your work-in-office record for {date:%B} {date.day}, {date.year} was rejected. "
        "Open {url} to correct it.",
    ),
    UserPreference.Language.VIETNAMESE: (
        "Bản ghi làm việc tại văn phòng cần sửa",
        "Bản ghi làm việc tại văn phòng ngày {date:%d/%m/%Y} của bạn bị từ chối. Mở {url} để sửa.",
    ),
}


def send_rejection_email(record):
    recipient = record.employee.user.email
    subject, message = localized_email(REJECTION_EMAIL, saved_language(recipient))
    url = f"{settings.WIO_APP_URL}/work-in-office/{record.pk}"
    try:
        send_mail(
            subject=subject,
            message=message.format(date=record.work_date, url=url),
            from_email=settings.DEFAULT_FROM_EMAIL,
            recipient_list=[recipient],
            fail_silently=False,
        )
    except Exception as error:
        logger.error(
            "approval_rejection_email_failed",
            extra={"error_class": type(error).__name__},
        )
        raise RejectionEmailDeliveryError from error


def role_membership(user, role, label):
    memberships = list(
        CompanyMembership.objects.filter(
            user=user,
            user__is_active=True,
            is_active=True,
            company__is_active=True,
        )
        .select_related("company")
        .order_by("pk")[:2]
    )
    if not memberships:
        raise ValidationError(f"An active {label} membership is required.")
    if len(memberships) != 1:
        raise ValidationError(f"Active {label} membership scope is ambiguous.")
    membership = memberships[0]
    if membership.role != role:
        raise ValidationError(f"An active {label} membership is required.")
    return membership


def _owned_claims(manager):
    """Claims this manager may decide: never their own, whatever the snapshot says."""
    return WorkInOfficeRecord.objects.filter(
        employee__company=manager.company,
        approval_owner_snapshot__membership_id=manager.pk,
    ).exclude(employee=manager)


def scoped_pending(manager):
    return _owned_claims(manager).filter(review_state=WorkInOfficeRecord.ReviewState.PENDING)


def _members_matching(company, search):
    # shortcut: folds every name of the company in Python, store a folded column past ~10k members
    wanted = fold_text(search)
    people = CompanyMembership.objects.filter(company=company).values_list(
        "pk", "user__first_name", "user__last_name", "user__email"
    )
    return [
        pk
        for pk, first_name, last_name, email in people
        if wanted in fold_text(f"{first_name} {last_name}") or wanted in fold_text(email)
    ]


def filter_claims(
    records, *, company, search="", start_date=None, end_date=None, reconciliation_only=False
):
    """Annotate ``is_reconciliation`` and apply the filters shared by queue and history."""
    records = records.annotate(
        is_reconciliation=Exists(
            FiscalPeriod.objects.filter(
                company=company,
                state=FiscalPeriod.State.RECONCILIATION,
                start_date__lte=OuterRef("work_date"),
                end_date__gte=OuterRef("work_date"),
            )
        )
    )
    if search:
        records = records.filter(employee__in=_members_matching(company, search))
    if start_date:
        records = records.filter(work_date__gte=start_date)
    if end_date:
        records = records.filter(work_date__lte=end_date)
    if reconciliation_only:
        records = records.filter(is_reconciliation=True)
    return records


def decision_events(manager, *, outcome=None, **filters):
    """Decisions this manager made, newest first, whatever happened to the claim later."""
    records = filter_claims(
        WorkInOfficeRecord.objects.filter(employee__company=manager.company).exclude(
            employee=manager
        ),
        company=manager.company,
        **filters,
    )
    ended_by = AuditEvent.objects.filter(
        target_type=RECORD_TARGET,
        target_id=OuterRef("target_id"),
        event_type__in=DECISION_ENDING_EVENTS,
        pk__gt=OuterRef("pk"),
    ).order_by("pk")
    return (
        AuditEvent.objects.filter(
            actor=manager.user,
            target_type=RECORD_TARGET,
            event_type__in=[DECISION_EVENTS[outcome]] if outcome else DECISION_EVENTS.values(),
            target_id__in=records.annotate(key=Cast("pk", CharField())).values("key"),
        )
        .annotate(ended_by=Subquery(ended_by.values("event_type")[:1]))
        .order_by("-created_at", "-pk")
    )


def _locked_actor_scope(*, membership, role, label):
    User.objects.select_for_update().get(pk=membership.user_id)
    memberships = list(
        CompanyMembership.objects.select_for_update()
        .filter(
            user_id=membership.user_id,
            user__is_active=True,
            is_active=True,
            company__is_active=True,
        )
        .select_related("company", "user")
        .order_by("pk")[:2]
    )
    if (
        len(memberships) != 1
        or memberships[0].pk != membership.pk
        or memberships[0].company_id != membership.company_id
        or memberships[0].role != role
    ):
        raise ValidationError(f"An active {label} membership is required.")
    return memberships[0]


def _locked_scoped_record(*, manager, record_id):
    identity = _owned_claims(manager).select_related("employee").filter(pk=record_id).first()
    if identity is None:
        raise ValidationError("Claim is unavailable or outside your assignment scope.")
    if identity.review_state != WorkInOfficeRecord.ReviewState.PENDING:
        raise RuntimeError("stale")
    period = lock_wio_period(
        company_id=identity.employee.company_id,
        work_date=identity.work_date,
    )
    manager = _locked_actor_scope(
        membership=manager,
        role=CompanyMembership.Role.MANAGER,
        label="manager",
    )
    record = _owned_claims(manager).select_for_update(of=("self",)).filter(pk=record_id).first()
    if record is None:
        raise ValidationError("Claim is unavailable or outside your assignment scope.")
    if record.review_state != WorkInOfficeRecord.ReviewState.PENDING:
        raise RuntimeError("stale")
    return record, period, manager


@transaction.atomic
def approve_record(*, manager, record_id, version):
    record, _, manager = _locked_scoped_record(manager=manager, record_id=record_id)
    if version is None or record.version != version:
        raise RuntimeError("stale")
    record.review_state = WorkInOfficeRecord.ReviewState.APPROVED
    record.approved_at = current_time()
    record.approved_by_snapshot = {"membership_id": manager.pk, "role": manager.role}
    record.approval_method = WorkInOfficeRecord.ApprovalMethod.MANAGER_APPROVED
    record.version += 1
    record.save(
        update_fields=[
            "review_state",
            "approved_at",
            "approved_by_snapshot",
            "approval_method",
            "version",
            "updated_at",
        ]
    )
    audit_record(actor=manager.user, event_type="work_logs.record_approved", record=record)
    return record


def approve_batch(*, manager, items):
    """Approve each claim in its own transaction, so one failure leaves the others saved.

    Locks never outlive one item, and items run in primary-key order, so overlapping batches
    cannot wait for each other in a circle.
    """
    results = {}
    for item in sorted(items, key=lambda item: item["id"]):
        record_id = item["id"]
        try:
            record = approve_record(manager=manager, record_id=record_id, version=item["version"])
        except RuntimeError:
            result = {
                "status": "changed",
                "detail": "Claim changed. Reload latest state and retry.",
            }
        except ValidationError as error:
            result = {"status": "refused", "detail": error.messages[0]}
        except Exception as error:
            logger.error("approval_batch_item_failed", extra={"error_class": type(error).__name__})
            result = {
                "status": "failed",
                "detail": "Approval action is temporarily unavailable. Try again later.",
            }
        else:
            result = {"status": "approved", "version": record.version}
        results[record_id] = {"id": record_id, **result}
    return [results[item["id"]] for item in items]


@transaction.atomic
def reject_scoped_record(*, manager, record_id, version, reason):
    if not reason or not reason.strip():
        raise ValidationError("A rejection reason is required.")
    record, period, manager = _locked_scoped_record(manager=manager, record_id=record_id)
    if version is None or record.version != version:
        raise RuntimeError("stale")
    result = reject_record(
        record=record,
        actor=manager.user,
        reason=reason.strip(),
        period=period,
    )
    send_rejection_email(result)
    return result


@transaction.atomic
def undo_approval(*, manager, record_id, version):
    identity = (
        WorkInOfficeRecord.objects.select_related("employee")
        .filter(
            pk=record_id,
            employee__company=manager.company,
            approved_by_snapshot__membership_id=manager.pk,
            review_state=WorkInOfficeRecord.ReviewState.APPROVED,
            approval_method=WorkInOfficeRecord.ApprovalMethod.MANAGER_APPROVED,
        )
        .first()
    )
    if identity is None:
        raise ValidationError("Approval is unavailable for undo.")
    lock_wio_period(
        company_id=identity.employee.company_id,
        work_date=identity.work_date,
    )
    manager = _locked_actor_scope(
        membership=manager,
        role=CompanyMembership.Role.MANAGER,
        label="manager",
    )
    record = WorkInOfficeRecord.objects.select_for_update().filter(pk=record_id).first()
    if (
        record is None
        or record.employee.company_id != manager.company_id
        or record.approved_by_snapshot.get("membership_id") != manager.pk
        or record.review_state != WorkInOfficeRecord.ReviewState.APPROVED
        or record.approval_method != WorkInOfficeRecord.ApprovalMethod.MANAGER_APPROVED
    ):
        raise ValidationError("Approval is unavailable for undo.")
    if version is None or record.version != version:
        raise RuntimeError("stale")
    if record.approved_at is None or current_time() > record.approved_at + timedelta(seconds=10):
        raise ValidationError("The 10-second undo window has expired.")
    record.review_state = WorkInOfficeRecord.ReviewState.PENDING
    record.approved_at = None
    record.approved_by_snapshot = {}
    record.approval_method = None
    record.version += 1
    record.save(
        update_fields=[
            "review_state",
            "approved_at",
            "approved_by_snapshot",
            "approval_method",
            "version",
            "updated_at",
        ]
    )
    audit_record(actor=manager.user, event_type="work_logs.approval_undone", record=record)
    return record


@transaction.atomic
def assign_pending_record(*, hr, record_id, manager_id, version, reason):
    if not reason or not reason.strip():
        raise ValidationError("An assignment reason is required.")
    identity = (
        WorkInOfficeRecord.objects.select_related("employee")
        .filter(
            pk=record_id,
            employee__company=hr.company,
            review_state__in=(
                WorkInOfficeRecord.ReviewState.PENDING_ASSIGNMENT,
                WorkInOfficeRecord.ReviewState.PENDING,
            ),
        )
        .first()
    )
    if identity is None:
        raise ValidationError("Claim is unavailable for assignment.")
    lock_wio_period(
        company_id=identity.employee.company_id,
        work_date=identity.work_date,
    )
    hr = _locked_actor_scope(
        membership=hr,
        role=CompanyMembership.Role.HR_ADMIN,
        label="HR/admin",
    )
    record = (
        WorkInOfficeRecord.objects.select_for_update(of=("self",))
        .filter(
            pk=record_id,
            employee__company=hr.company,
            review_state__in=(
                WorkInOfficeRecord.ReviewState.PENDING_ASSIGNMENT,
                WorkInOfficeRecord.ReviewState.PENDING,
            ),
        )
        .first()
    )
    if record is None:
        raise ValidationError("Claim is unavailable for assignment.")
    if version is None or record.version != version:
        raise RuntimeError("stale")
    manager_identity = (
        CompanyMembership.objects.filter(pk=manager_id).values("user_id", "company_id").first()
    )
    manager = None
    if manager_identity and manager_identity["company_id"] == hr.company_id:
        User.objects.select_for_update().get(pk=manager_identity["user_id"])
        manager = (
            CompanyMembership.objects.select_for_update()
            .filter(
                pk=manager_id,
                company_id=hr.company_id,
                is_active=True,
                user__is_active=True,
                role=CompanyMembership.Role.MANAGER,
            )
            .first()
        )
    if manager is None:
        raise ValidationError("Choose an active manager in the same company.")
    if manager.pk == record.employee_id:
        raise ValidationError("Choose a manager other than the person who made this claim.")
    previous_state = record.review_state
    previous_manager_id = record.approval_owner_snapshot.get("membership_id")
    if (
        previous_state == WorkInOfficeRecord.ReviewState.PENDING
        and previous_manager_id == manager.pk
    ):
        raise ValidationError("Choose a different manager for reassignment.")
    record.review_state = WorkInOfficeRecord.ReviewState.PENDING
    record.approval_owner_snapshot = {
        "membership_id": manager.pk,
        "assigned_by_membership_id": hr.pk,
        "assigned_reason": reason.strip(),
    }
    record.version += 1
    record.save(update_fields=["review_state", "approval_owner_snapshot", "version", "updated_at"])
    audit_record(
        actor=hr.user,
        event_type=(
            "work_logs.record_pending_reassigned"
            if previous_state == WorkInOfficeRecord.ReviewState.PENDING
            else "work_logs.record_pending_assignment_resolved"
        ),
        record=record,
        reason=reason.strip(),
        from_state=previous_state,
        to_state=record.review_state,
        previous_manager_membership_id=previous_manager_id,
        assigned_manager_membership_id=manager.pk,
    )
    return record


@transaction.atomic
def expire_pending_for_period(period):
    period = FiscalPeriod.objects.select_for_update().get(pk=period.pk)
    # Without `of`, PostgreSQL also locks the joined memberships, in an order that can deadlock.
    records = list(
        WorkInOfficeRecord.objects.select_for_update(of=("self",)).filter(
            employee__company=period.company,
            work_date__range=(period.start_date, period.end_date),
            review_state__in=[
                WorkInOfficeRecord.ReviewState.PENDING,
                WorkInOfficeRecord.ReviewState.PENDING_ASSIGNMENT,
            ],
        )
    )
    for record in records:
        record.review_state = WorkInOfficeRecord.ReviewState.EXPIRED_PENDING
        record.version += 1
        record.save(update_fields=["review_state", "version", "updated_at"])
        audit_record(actor=None, event_type="work_logs.record_expired_pending", record=record)
    return len(records)
