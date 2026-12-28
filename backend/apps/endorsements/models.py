from django.db import models

from apps.accounts.models import CompanyMembership
from apps.work_logs.models import WorkInOfficeRecord


class Endorsement(models.Model):
    """A colleague's word on one in-office record. A signal only: it never changes the record."""

    class State(models.TextChoices):
        REQUESTED = "requested", "Requested"
        ENDORSED = "endorsed", "Endorsed"
        WITHDRAWN = "withdrawn", "Withdrawn"

    record = models.ForeignKey(
        WorkInOfficeRecord, on_delete=models.CASCADE, related_name="endorsements"
    )
    colleague = models.ForeignKey(
        CompanyMembership, on_delete=models.PROTECT, related_name="endorsements"
    )
    state = models.CharField(max_length=20, choices=State.choices, default=State.REQUESTED)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["pk"]
        constraints = [
            models.UniqueConstraint(
                fields=["record", "colleague"], name="endorsements_one_tag_per_colleague"
            )
        ]

    def __str__(self):
        return f"Endorsement {self.pk}: {self.state}"
