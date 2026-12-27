from datetime import timedelta

from django.core.exceptions import ValidationError
from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from apps.audit.models import AuditEvent
from apps.work_logs.finalization import run_finalization
from apps.work_logs.lifecycle import advance_fiscal_period_states
from apps.work_logs.models import FiscalPeriod
from apps.work_logs.planner import notify_planner_purge

PURGE_NOTICE_EVENT = "work_logs.planner_purge_notified"
PURGE_NOTICE_LEAD = timedelta(days=14)


def send_purge_notice_once(period):
    if AuditEvent.objects.filter(
        event_type=PURGE_NOTICE_EVENT,
        target_type="work_logs.FiscalPeriod",
        target_id=str(period.pk),
    ).exists():
        return
    # shortcut: a delivery failure repeats the notice for people already mailed, until
    # notify_planner_purge records delivery per person.
    sent = notify_planner_purge(period)["notifications_sent"]
    if sent:
        AuditEvent.objects.create(
            event_type=PURGE_NOTICE_EVENT,
            target_type="work_logs.FiscalPeriod",
            target_id=str(period.pk),
            metadata={"notifications_sent": sent},
        )


class Command(BaseCommand):
    help = (
        "Advance fiscal periods, send Planner purge notices, and finalize periods past their "
        "cutoff. Safe to repeat. Reopened periods need finalize_fiscal_period."
    )

    def handle(self, *args, **options):
        self.failures = []
        now = timezone.now()
        self._run("advance periods", advance_fiscal_period_states)
        # HR reopens a period to correct it, so only a person may finalize it again.
        periods = (
            FiscalPeriod.objects.exclude(state=FiscalPeriod.State.FINAL)
            .filter(reopened_at__isnull=True)
            .order_by("end_date", "pk")
        )
        for period in periods.filter(
            reconciliation_cutoff__gt=now, reconciliation_cutoff__lte=now + PURGE_NOTICE_LEAD
        ):
            self._run(f"notify period {period.pk}", send_purge_notice_once, period)
        for period_id in periods.filter(reconciliation_cutoff__lt=now).values_list("pk", flat=True):
            self._run(f"finalize period {period_id}", run_finalization, period_id)
        if self.failures:
            raise CommandError("Fiscal jobs failed: " + "; ".join(self.failures))
        self.stdout.write(self.style.SUCCESS("Fiscal jobs finished."))

    def _run(self, label, job, *args):
        """Keep going after a failure. Only validation messages are safe to print."""
        try:
            job(*args)
        except ValidationError as error:
            self.failures.append(f"{label}: {error.messages[0]}")
        except Exception as error:
            self.failures.append(f"{label}: {error.__class__.__name__}")
