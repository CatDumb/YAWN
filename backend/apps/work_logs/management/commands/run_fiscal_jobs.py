from datetime import timedelta

from django.core.exceptions import ValidationError
from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from apps.accounts.models import Company
from apps.audit.models import AuditEvent
from apps.work_logs.finalization import run_finalization
from apps.work_logs.lifecycle import advance_fiscal_period_states
from apps.work_logs.models import FiscalPeriod
from apps.work_logs.planner import notify_planner_purge

SCHEDULED_EVENT = "work_logs.finalization_scheduled"
NOTICE_LEAD = timedelta(days=14)


class Command(BaseCommand):
    help = (
        "Advance fiscal periods, send Planner purge notices, and finalize periods past their "
        "cutoff. Safe to repeat. Reopened periods, and periods this job did not see during the "
        "14 days before their cutoff, need finalize_fiscal_period."
    )

    def handle(self, *args, **options):
        self.failures = []
        for company in Company.objects.order_by("pk"):
            self._run(
                f"advance periods of company {company.pk}",
                advance_fiscal_period_states,
                company=company,
            )
        now = timezone.now()
        periods = (
            FiscalPeriod.objects.exclude(state=FiscalPeriod.State.FINAL)
            .filter(reopened_at__isnull=True)
            .order_by("company_id", "end_date", "pk")
        )
        for period in periods.filter(
            reconciliation_cutoff__gt=now, reconciliation_cutoff__lte=now + NOTICE_LEAD
        ):
            self._run(f"notify period {period.pk}", notify_planner_purge, period)
            self._run(f"schedule period {period.pk}", self._schedule, period)
        for period in periods.filter(reconciliation_cutoff__lte=now):
            if self._scheduled(period).exists():
                self._run(
                    f"finalize period {period.pk}", run_finalization, period.pk, automatic=True
                )
            else:
                # Expiry and purge cannot be undone, and nobody was warned about this period.
                self.stderr.write(
                    f"Fiscal period {period.pk} was already past its cutoff. Review it, then "
                    "finalize it in Django Admin or run: "
                    f"python manage.py finalize_fiscal_period {period.pk}"
                )
        if self.failures:
            raise CommandError("Fiscal jobs failed: " + "; ".join(self.failures))
        self.stdout.write(self.style.SUCCESS("Fiscal jobs finished."))

    def _scheduled(self, period):
        return AuditEvent.objects.filter(
            event_type=SCHEDULED_EVENT,
            target_type="work_logs.FiscalPeriod",
            target_id=str(period.pk),
        )

    def _schedule(self, period):
        if not self._scheduled(period).exists():
            AuditEvent.objects.create(
                event_type=SCHEDULED_EVENT,
                target_type="work_logs.FiscalPeriod",
                target_id=str(period.pk),
                metadata={"cutoff": period.reconciliation_cutoff.isoformat()},
            )

    def _run(self, label, job, *args, **kwargs):
        """Keep going after a failure. Only validation messages are safe to print."""
        try:
            job(*args, **kwargs)
        except ValidationError as error:
            self.failures.append(f"{label}: {error.messages[0]}")
        except Exception as error:
            self.failures.append(f"{label}: {error.__class__.__name__}")
