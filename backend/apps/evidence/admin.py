from django import forms
from django.contrib import admin, messages
from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import F
from django.urls import reverse
from django.utils.html import format_html

from apps.evidence.models import EvidenceHold, EvidenceImage
from apps.evidence.services import place_hold, release_hold
from apps.work_logs.admin import AuditedAdmin, reason_confirmation
from apps.work_logs.models import WorkInOfficeRecord
from apps.work_logs.services import _validated_audit_reason


class EvidenceHoldForm(forms.ModelForm):
    class Meta:
        model = EvidenceHold
        fields = ["record", "reason"]

    def clean_reason(self):
        return _validated_audit_reason(self.cleaned_data["reason"])


@admin.register(EvidenceHold)
class EvidenceHoldAdmin(AuditedAdmin):
    form = EvidenceHoldForm
    company_lookup = "record__employee__company"
    list_display = ("record", "reason", "placed_by", "created_at")
    list_select_related = ("record__employee__user", "record__employee__company", "placed_by")
    raw_id_fields = ("record",)
    actions = ("release_selected",)

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        # Releasing needs a reason, so it is an action.
        return False

    def formfield_for_foreignkey(self, db_field, request, **kwargs):
        if db_field.name == "record":
            records = WorkInOfficeRecord.objects.all()
            company_ids = self._allowed_company_ids(request.user)
            if company_ids is not None:
                records = records.filter(employee__company__in=company_ids)
            kwargs["queryset"] = records
        return super().formfield_for_foreignkey(db_field, request, **kwargs)

    def save_model(self, request, obj, form, change):
        hold = place_hold(record_id=obj.record_id, actor=request.user, reason=obj.reason)
        obj.__dict__.update(hold.__dict__)
        kept = EvidenceImage.objects.live().filter(record=obj.record_id).count()
        self.message_user(request, f"The hold keeps {kept} image(s) on this record.")

    @admin.action(description="Release selected legal holds")
    @transaction.atomic
    def release_selected(self, request, queryset):
        reason, response = reason_confirmation(
            self,
            request,
            queryset,
            title="Release legal holds",
            submit_label="Release holds",
        )
        if response:
            return response
        for hold in queryset:
            try:
                release_hold(record_id=hold.record_id, actor=request.user, reason=reason)
            except ValidationError as error:
                self.message_user(request, f"{hold}: {error.messages[0]}", messages.ERROR)


@admin.register(EvidenceImage)
class EvidenceImageAdmin(AuditedAdmin):
    """Read-only. The link goes through the audited endpoint, like every other view."""

    company_lookup = "record__employee__company"
    list_display = ("record", "stored_at", "purge_after", "image")
    list_display_links = None
    list_select_related = ("record__employee__user", "record__employee__company")
    search_fields = ("record__employee__user__email",)

    def get_queryset(self, request):
        # Unsubmitted images stay private to their owner here too.
        return (
            super()
            .get_queryset(request)
            .live()
            .filter(stored_at__lte=F("record__submitted_at"))
            .with_purge_after()
        )

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False

    @admin.display(description="Delete after")
    def purge_after(self, obj):
        return obj.purge_after

    @admin.display(description="Image")
    def image(self, obj):
        return format_html(
            '<a href="{}" target="_blank" rel="noopener noreferrer">Open</a>',
            reverse("evidence-image", args=[obj.pk]),
        )
