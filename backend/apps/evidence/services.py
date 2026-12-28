import logging
from datetime import timedelta
from uuid import uuid4

from django.core.exceptions import ValidationError
from django.core.files.base import ContentFile
from django.core.files.storage import storages
from django.db import transaction
from django.db.models import Q
from django.db.models.functions import Coalesce

from apps.accounts.models import Company, CompanyMembership
from apps.audit.models import AuditEvent
from apps.common.images import MAX_UPLOAD_BYTES, sanitize_image
from apps.evidence.models import EvidenceHold, EvidenceImage
from apps.work_logs.approvals import _locked_actor_scope
from apps.work_logs.models import WorkInOfficeRecord
from apps.work_logs.services import (
    _validated_audit_reason,
    current_time,
    lock_wio_period,
    locked_hr_mutation_scope,
)

logger = logging.getLogger("wio.evidence")

MAX_IMAGES_PER_RECORD = 3
MAX_UPLOADS_PER_HOUR = 20
EDITABLE_STATES = (
    WorkInOfficeRecord.ReviewState.DRAFT,
    WorkInOfficeRecord.ReviewState.REJECTED,
)


def _audit(*, actor, event_type, target, record, **metadata):
    # Never targeted at the record: employees and managers read everything in that timeline.
    AuditEvent.objects.create(
        actor=actor,
        event_type=event_type,
        target_type=target._meta.label,
        target_id=str(target.pk),
        metadata={"record_id": record.pk if record else None, **metadata},
    )


def visible_records(membership):
    """Records whose evidence this member may ask for. Endorsers are absent on purpose."""
    scope = Q(employee=membership)
    if membership.role == CompanyMembership.Role.HR_ADMIN:
        scope |= Q(submitted_at__isnull=False)
    elif membership.role == CompanyMembership.Role.MANAGER:
        # Only the snapshotted owner can decide a claim, so this covers past decisions too.
        scope |= Q(approval_owner_snapshot__membership_id=membership.pk)
    return WorkInOfficeRecord.objects.filter(scope, employee__company=membership.company_id)


def visible_images(membership):
    return EvidenceImage.objects.live().filter(
        Q(record__employee=membership) | Q(pk__in=EvidenceImage.objects.reviewable()),
        record__in=visible_records(membership),
    )


def read_image(image):
    # Read it whole: R2 opens lazily, and a view must not be audited before the photo arrived.
    with storages["private"].open(image.storage_key) as file:
        return file.read()


def audit_view(*, actor, membership, image):
    _audit(
        actor=actor,
        event_type="evidence.image_viewed",
        target=image,
        record=image.record,
        actor_role=membership.role,
        actor_company_id=membership.company_id,
    )


def _locked_editable_record(owner, record_id):
    identity = WorkInOfficeRecord.objects.filter(pk=record_id, employee=owner).first()
    if identity is None:
        raise RuntimeError("stale")
    lock_wio_period(company_id=owner.company_id, work_date=identity.work_date)
    owner = _locked_actor_scope(membership=owner, role=owner.role, label="company")
    record = (
        WorkInOfficeRecord.objects.select_for_update().filter(pk=record_id, employee=owner).first()
    )
    if record is None:
        raise RuntimeError("stale")
    if record.review_state not in EDITABLE_STATES:
        raise ValidationError("Evidence can change only before submission.", code="locked")
    return record


def _check_room(record):
    if EvidenceImage.objects.live().filter(record=record).count() >= MAX_IMAGES_PER_RECORD:
        raise ValidationError("A record can have at most 3 images.", code="image_limit")


@transaction.atomic
def _reserve(owner, record_id):
    """Count and record the attempt under the same locks. Failed ones count towards the hour."""
    record = _locked_editable_record(owner, record_id)
    now = current_time()
    if (
        EvidenceImage.objects.filter(owner=owner, created_at__gt=now - timedelta(hours=1)).count()
        >= MAX_UPLOADS_PER_HOUR
    ):
        raise ValidationError("Too many uploads. Try again in an hour.", code="rate_limited")
    _check_room(record)
    return EvidenceImage.objects.create(
        record=record,
        owner=owner,
        storage_key=f"evidence/{uuid4().hex}.jpg",
        created_at=now,
    )


@transaction.atomic
def _mark_stored(*, owner, actor, image, byte_size, width, height):
    # The record may have been submitted or deleted while the file was being written.
    record = _locked_editable_record(owner, image.record_id)
    # The deciding check: other uploads may have been published since this one started.
    _check_room(record)
    updated = EvidenceImage.objects.filter(
        pk=image.pk, delete_requested_at__isnull=True, deleted_at__isnull=True
    ).update(stored_at=current_time(), byte_size=byte_size, width=width, height=height)
    if not updated:
        raise RuntimeError("stale")
    _audit(actor=actor, event_type="evidence.image_added", target=image, record=record)


def add_image(*, owner, actor, record_id, upload):
    """Reserve a row, write the file, then publish it.

    The row is committed before the file exists, so whatever fails afterwards, even the process,
    leaves a row that leads the purge to the file.
    """
    if upload.size > MAX_UPLOAD_BYTES:
        raise ValidationError("Image must be 5 MB or smaller.", code="too_large")
    image = _reserve(owner, record_id)
    try:
        try:
            content, width, height = sanitize_image(upload)
        except ValidationError as error:
            raise ValidationError(error.messages[0], code=error.code or "invalid_image") from error
        storages["private"].save(image.storage_key, ContentFile(content))
        _mark_stored(
            owner=owner,
            actor=actor,
            image=image,
            byte_size=len(content),
            width=width,
            height=height,
        )
    except Exception:
        try:
            erase(image)
        except Exception as error:
            _log_failure("evidence_discard_failed", image.pk, error)
        raise
    return image


@transaction.atomic
def remove_image(*, owner, actor, record_id, image_id):
    record = _locked_editable_record(owner, record_id)
    if EvidenceHold.objects.filter(record=record).exists():
        raise ValidationError("This evidence is under a legal hold.", code="held")
    image = EvidenceImage.objects.live().filter(pk=image_id, record=record).first()
    if image is None:
        raise RuntimeError("stale")
    image.delete_requested_at = current_time()
    image.save(update_fields=["delete_requested_at"])
    _audit(actor=actor, event_type="evidence.image_removed", target=image, record=record)
    transaction.on_commit(lambda: erase(image), robust=True)


def _log_failure(event, image_id, error):
    logger.error(event, extra={"evidence_id": image_id, "error_class": type(error).__name__})


def erase(image):
    """Delete the file, then mark the row. Returns False when the next purge must retry."""
    try:
        storages["private"].delete(image.storage_key)
    except FileNotFoundError:
        pass
    except Exception as error:
        _log_failure("evidence_file_delete_failed", image.pk, error)
        return False
    now = current_time()
    with transaction.atomic():
        marked = EvidenceImage.objects.filter(pk=image.pk, deleted_at__isnull=True).update(
            deleted_at=now, delete_requested_at=Coalesce("delete_requested_at", now)
        )
        if marked and image.stored_at:
            _audit(
                actor=None,
                event_type="evidence.image_deleted",
                target=image,
                record=image.record,
            )
    return True


def erase_with_record(sender, instance, **kwargs):
    """Delete a record's files once its deletion commits; the purge retries what fails here."""
    # Read the rows now: the deletion is about to clear their link to the record.
    images = list(EvidenceImage.objects.live().filter(record=instance))
    for image in images:
        image.record = None
        transaction.on_commit(lambda image=image: erase(image), robust=True)


@transaction.atomic
def _claim_for_purge(image_id):
    """Commit to deleting one image, or return None when a hold or transition came first."""
    record_id = EvidenceImage.objects.values_list("record_id", flat=True).get(pk=image_id)
    if record_id:
        # Holds and transitions take this lock too, so they land wholly before or after the claim.
        WorkInOfficeRecord.objects.select_for_update().filter(pk=record_id).first()
    now = current_time()
    image = EvidenceImage.objects.due(now).filter(pk=image_id).first()
    if image and image.delete_requested_at is None:
        image.delete_requested_at = now
        image.save(update_fields=["delete_requested_at"])
    return image


def purge_expired():
    """Return (deleted, failed). Each image is on its own, so one failure stops nothing."""
    deleted = failed = 0
    for image_id in list(EvidenceImage.objects.due(current_time()).values_list("pk", flat=True)):
        try:
            image = _claim_for_purge(image_id)
            if image is None:
                continue
            erased = erase(image)
        except Exception as error:
            _log_failure("evidence_purge_failed", image_id, error)
            erased = False
        deleted += erased
        failed += not erased
    return deleted, failed


def _locked_record_for_hold(actor, record_id):
    identity = WorkInOfficeRecord.objects.select_related("employee").get(pk=record_id)
    # Same lock order as every other write. lock_wio_period would refuse a final period.
    Company.objects.select_for_update().get(pk=identity.employee.company_id)
    locked_hr_mutation_scope(
        actor=actor,
        company_id=identity.employee.company_id,
        employee_id=identity.employee_id,
        employee_user_id=identity.employee.user_id,
    )
    record = WorkInOfficeRecord.objects.select_for_update().filter(pk=record_id).first()
    if record is None:
        raise ValidationError("This record no longer exists.")
    return record


@transaction.atomic
def place_hold(*, record_id, actor, reason):
    reason = _validated_audit_reason(reason)
    record = _locked_record_for_hold(actor, record_id)
    if EvidenceHold.objects.filter(record=record).exists():
        raise ValidationError("This record is already under a legal hold.")
    hold = EvidenceHold.objects.create(record=record, reason=reason, placed_by=actor)
    _audit(
        actor=actor,
        event_type="evidence.hold_placed",
        target=hold,
        record=record,
        reason=reason,
    )
    return hold


@transaction.atomic
def release_hold(*, record_id, actor, reason):
    reason = _validated_audit_reason(reason)
    record = _locked_record_for_hold(actor, record_id)
    hold = EvidenceHold.objects.filter(record=record).first()
    if hold is None:
        raise ValidationError("This record is not under a legal hold.")
    _audit(
        actor=actor,
        event_type="evidence.hold_released",
        target=hold,
        record=record,
        reason=reason,
    )
    hold.delete()
