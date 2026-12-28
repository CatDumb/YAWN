from django.apps import AppConfig


class EvidenceConfig(AppConfig):
    name = "apps.evidence"

    def ready(self):
        from django.db.models.signals import pre_delete

        from apps.evidence.services import erase_with_record
        from apps.work_logs.models import WorkInOfficeRecord

        # A signal, because work_logs must not import this app. It also covers cascades.
        pre_delete.connect(
            erase_with_record,
            sender=WorkInOfficeRecord,
            dispatch_uid="evidence.erase_with_record",
        )
