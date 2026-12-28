from datetime import timedelta

from django.conf import settings
from django.db import models
from django.db.models import Case, ExpressionWrapper, F, Q, Value, When
from django.db.models.functions import Coalesce, Greatest
from django.utils import timezone

from apps.accounts.models import CompanyMembership
from apps.work_logs.models import WorkInOfficeRecord

RETENTION = timedelta(days=90)
# A row still without a file after this long belongs to an upload that died.
UPLOAD_GRACE = timedelta(hours=1)


def _after(expression, delay):
    return ExpressionWrapper(expression + Value(delay), output_field=models.DateTimeField())


class EvidenceImageQuerySet(models.QuerySet):
    def live(self):
        return self.filter(
            stored_at__isnull=False,
            delete_requested_at__isnull=True,
            deleted_at__isnull=True,
            record__isnull=False,
        )

    def reviewable(self):
        """Images that anyone but the owner may see: submitted, for a claim that still stands."""
        return (
            self.live()
            .filter(stored_at__lte=F("record__submitted_at"))
            .exclude(record__review_state=WorkInOfficeRecord.ReviewState.NOT_REQUIRED)
        )

    def with_purge_after(self):
        """The only definition of the retention deadline.

        It is read from the record's current state and timestamps, never stored, so undo,
        reversal, resubmission and restoring cannot leave an old deadline behind. NULL means keep.
        """
        state = WorkInOfficeRecord.ReviewState
        updated_at = F("record__updated_at")
        return self.annotate(
            purge_after=Case(
                When(delete_requested_at__isnull=False, then=F("delete_requested_at")),
                When(stored_at__isnull=True, then=_after(F("created_at"), UPLOAD_GRACE)),
                When(record__isnull=True, then=F("created_at")),
                When(
                    record__review_state=state.APPROVED,
                    then=_after(Coalesce(F("record__approved_at"), updated_at), RETENTION),
                ),
                When(
                    record__review_state=state.REJECTED,
                    then=_after(Coalesce(F("record__rejected_at"), updated_at), RETENTION),
                ),
                # Expiry is the last write to the record; only a restore, which leaves it, follows.
                When(
                    record__review_state=state.EXPIRED_PENDING, then=_after(updated_at, RETENTION)
                ),
                # A draft nobody submits would otherwise keep its photos for ever.
                When(
                    record__review_state=state.DRAFT,
                    then=_after(Greatest(updated_at, F("stored_at")), RETENTION),
                ),
                # There is no office claim left to support.
                When(
                    record__review_state=state.NOT_REQUIRED,
                    then=Coalesce(F("record__submitted_at"), updated_at),
                ),
                default=Value(None),
                output_field=models.DateTimeField(),
            )
        )

    def due(self, now):
        # A hold protects stored images only, and only until their deletion has been committed.
        return (
            self.with_purge_after()
            .filter(deleted_at__isnull=True, purge_after__lte=now)
            .filter(
                Q(record__evidence_hold__isnull=True)
                | Q(delete_requested_at__isnull=False)
                | Q(stored_at__isnull=True)
            )
        )


class EvidenceImage(models.Model):
    """One sanitized photo. The row outlives the file; `deleted_at` says the file is gone."""

    # SET_NULL, not CASCADE: a row that vanished could never tell the purge about its file.
    record = models.ForeignKey(
        WorkInOfficeRecord,
        null=True,
        on_delete=models.SET_NULL,
        related_name="evidence_images",
    )
    owner = models.ForeignKey(
        CompanyMembership,
        null=True,
        on_delete=models.SET_NULL,
        related_name="evidence_images",
    )
    storage_key = models.CharField(max_length=100, unique=True)
    byte_size = models.PositiveIntegerField(null=True)
    width = models.PositiveIntegerField(null=True)
    height = models.PositiveIntegerField(null=True)
    created_at = models.DateTimeField(default=timezone.now)
    stored_at = models.DateTimeField(null=True)
    delete_requested_at = models.DateTimeField(null=True)
    deleted_at = models.DateTimeField(null=True)

    objects = EvidenceImageQuerySet.as_manager()

    class Meta:
        ordering = ["created_at", "pk"]
        indexes = [
            models.Index(fields=["owner", "created_at"], name="evidence_owner_created_idx"),
        ]

    def __str__(self):
        return f"Evidence image {self.pk}"


class EvidenceHold(models.Model):
    """While this row exists, the record's images are kept. Releasing the hold deletes it."""

    # PROTECT: nothing may delete a held record.
    record = models.OneToOneField(
        WorkInOfficeRecord, on_delete=models.PROTECT, related_name="evidence_hold"
    )
    reason = models.CharField(max_length=500)
    placed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+"
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at", "-pk"]
        verbose_name = "legal hold on evidence"
        verbose_name_plural = "legal holds on evidence"

    def __str__(self):
        return f"Legal hold: {self.record}"
