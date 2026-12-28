import logging
from datetime import timedelta
from decimal import Decimal

from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.mail import send_mail
from django.db import transaction
from django.utils.html import strip_tags

from apps.accounts.models import CompanyMembership, UserPreference
from apps.audit.models import AuditEvent
from apps.work_logs.models import (
    ApprovedLeave,
    CompanyHoliday,
    FiscalPeriod,
    RemoteWorkException,
    WorkIntentionOccurrence,
    WorkIntentionSeries,
)
from apps.work_logs.ratio import ratio_ledger
from apps.work_logs.services import company_today, eligibility_reason

logger = logging.getLogger("wio.planner")


PLANNER_PURGE_NOTICE_EVENT = "work_logs.planner_purge_notified"


class PlannerPurgeNotificationDeliveryError(Exception):
    """Raised when a Planner purge notification cannot be delivered."""


PLANNER_PURGE_EMAIL = {
    UserPreference.Language.ENGLISH: {
        "subject": "Your private Planner intentions will be purged",
        "message": (
            "Private Planner intentions for {period} ({start} through {end}) will be purged "
            "after cutoff {cutoff}. Open {url} if you want to review or change them before then."
        ),
    },
    UserPreference.Language.VIETNAMESE: {
        "subject": "Ý định riêng tư trong Planner sẽ được xóa",
        "message": (
            "Ý định riêng tư trong Planner cho {period} ({start} đến {end}) sẽ được xóa sau "
            "thời điểm chốt {cutoff}. Mở {url} nếu bạn muốn xem lại hoặc thay đổi "
            "trước thời điểm đó."
        ),
    },
}


def purge_notices(period):
    return AuditEvent.objects.filter(
        event_type=PLANNER_PURGE_NOTICE_EVENT,
        target_type="work_logs.FiscalPeriod",
        target_id=str(period.pk),
    )


def employees_awaiting_purge_notice(period):
    already_told = set(purge_notices(period).values_list("metadata__membership_id", flat=True))
    return (
        CompanyMembership.objects.filter(
            company=period.company,
            intentions__date__range=(period.start_date, period.end_date),
        )
        .exclude(pk__in=already_told)
        .select_related("user")
        .distinct()
        .order_by("pk")
    )


def notify_planner_purge(period):
    """Notify each affected user once, without exposing private intention content."""
    sent = 0
    failure = None
    for employee in employees_awaiting_purge_notice(period):
        preference = UserPreference.objects.filter(user=employee.user).first()
        language = preference.language if preference else UserPreference.Language.ENGLISH
        copy = PLANNER_PURGE_EMAIL.get(
            language,
            PLANNER_PURGE_EMAIL[UserPreference.Language.ENGLISH],
        )
        try:
            send_mail(
                subject=copy["subject"],
                message=copy["message"].format(
                    period=period.name,
                    start=period.start_date.isoformat(),
                    end=period.end_date.isoformat(),
                    cutoff=period.reconciliation_cutoff.isoformat(),
                    url=f"{settings.WIO_APP_URL}/planner",
                ),
                from_email=settings.DEFAULT_FROM_EMAIL,
                recipient_list=[employee.user.email],
                fail_silently=False,
            )
        except Exception as error:
            logger.error(
                "planner_purge_notification_failed",
                extra={"error_class": error.__class__.__name__},
            )
            failure = error
            continue
        AuditEvent.objects.create(
            event_type=PLANNER_PURGE_NOTICE_EVENT,
            target_type="work_logs.FiscalPeriod",
            target_id=str(period.pk),
            metadata={"membership_id": employee.pk},
        )
        sent += 1
    if failure is not None:
        raise PlannerPurgeNotificationDeliveryError from failure
    return {"notifications_sent": sent}


def eligibility_reason_map(employee, dates):
    if not dates:
        return {}
    start = min(dates)
    end = max(dates)
    reasons = {}
    weekday_dates = {current for current in dates if current.weekday() < 5}
    for current in dates:
        if current.weekday() >= 5:
            reasons[current] = ["Weekend"]

    holidays = set(
        CompanyHoliday.objects.filter(
            company=employee.company,
            date__range=(start, end),
        ).values_list("date", flat=True)
    )
    for current in weekday_dates & holidays:
        reasons[current] = ["Public holiday"]

    def overlapping_dates(model):
        rows = model.objects.filter(employee=employee, effective_from__lte=end).filter(
            effective_to__isnull=True
        ) | model.objects.filter(
            employee=employee,
            effective_from__lte=end,
            effective_to__gte=start,
        )
        affected = set()
        for row in rows:
            first = max(row.effective_from, start)
            last = min(row.effective_to or end, end)
            affected.update(
                first + timedelta(days=offset) for offset in range((last - first).days + 1)
            )
        return affected

    leave_dates = overlapping_dates(ApprovedLeave)
    remote_dates = overlapping_dates(RemoteWorkException)
    for current in weekday_dates - holidays:
        day_reasons = []
        if current in leave_dates:
            day_reasons.append("Approved leave")
        if current in remote_dates:
            day_reasons.append("Approved remote-work exception")
        if day_reasons:
            reasons[current] = day_reasons
    return {current: "; ".join(day_reasons) for current, day_reasons in reasons.items()}


def active_period(employee):
    today = company_today(employee.company)
    period = FiscalPeriod.objects.filter(
        company=employee.company,
        state=FiscalPeriod.State.ACTIVE,
        start_date__lte=today,
        end_date__gte=today,
    ).first()
    if period is None:
        raise ValidationError("Planner is available only in the current active fiscal period.")
    return period


def preview(*, employee, start, end, weekdays=None):
    period = active_period(employee)
    if start > end:
        raise ValidationError("Start date must not be after end date.")
    if start < company_today(employee.company) or end > period.end_date:
        raise ValidationError("Intentions must be today or later inside the active fiscal period.")
    allowed = set(weekdays or range(7))
    dates = [
        day
        for day in (start + timedelta(days=index) for index in range((end - start).days + 1))
        if day.weekday() in allowed
    ]
    existing = set(
        WorkIntentionOccurrence.objects.filter(
            employee=employee, date__range=(start, end)
        ).values_list("date", flat=True)
    )
    reasons = eligibility_reason_map(employee, dates)
    return [
        {
            "date": day,
            "reason": reasons.get(day),
            "existing": day in existing,
            "eligible": day not in reasons,
        }
        for day in dates
    ]


def projection(*, employee):
    """Return private plan coverage. This never contributes verified WIO credit."""
    period = active_period(employee)
    ledger = ratio_ledger(
        employee=employee,
        start_date=period.start_date,
        end_date=period.end_date,
        as_of_date=period.end_date,
    )
    today = company_today(employee.company)
    # An approved day already counts as covered, so a plan for the same day must not count twice.
    open_dates = {
        day.date
        for day in ledger["days"]
        if day.date >= today and day.eligible and not day.approval_credit
    }
    intentions = {
        date: (location, commitment)
        for date, location, commitment in WorkIntentionOccurrence.objects.filter(
            employee=employee, date__range=(today, period.end_date)
        ).values_list("date", "location", "commitment")
        if date in open_dates
    }
    firm = sum(plan == ("office", "firm") for plan in intentions.values())
    flexible = sum(plan == ("office", "flexible") for plan in intentions.values())
    approved = int(ledger["approved_days"])
    expected_total = ledger["expected_fraction_sum"]
    maximum = approved + firm + flexible
    return {
        "period": period,
        "expected_fraction_sum": str(expected_total),
        "approved_days": approved,
        "firm_office_days": firm,
        "flexible_office_days": flexible,
        "minimum_covered_days": approved + firm,
        "maximum_covered_days": maximum,
        "gap_after_maximum": str(max(expected_total - maximum, Decimal("0"))),
        "unplanned_eligible_days": len(open_dates) - len(intentions),
    }


def lock_planner(employee):
    """Serialize one employee's Planner writes, so races cannot collide on a date."""
    CompanyMembership.objects.select_for_update().get(pk=employee.pk)


def delete_empty_series(series):
    """A series holds the private note, so it must not outlive its last occurrence."""
    count, _ = series.filter(occurrences__isnull=True).delete()
    return count


def _intention_values(*, record, location=None, commitment=None, note=None):
    values = {
        "location": location if location is not None else record.location,
        "commitment": commitment if commitment is not None else record.commitment,
        "note": note if note is not None else record.note,
    }
    return _validated_intention_values(**values)


def _validated_intention_values(*, location, commitment, note):
    if location not in WorkIntentionSeries.LocationChoice.values:
        raise ValidationError("Planner location must be Office or Home.")
    if commitment not in WorkIntentionSeries.CommitmentChoice.values:
        raise ValidationError("Planner commitment must be Firm or Flexible.")
    if strip_tags(note) != note:
        raise ValidationError("Planner note must be plain text.")
    if len(note) > 300:
        raise ValidationError("Planner note must be 300 characters or fewer.")
    return {"location": location, "commitment": commitment, "note": note}


@transaction.atomic
def edit_intention(
    *, employee, record_id, version, scope, location=None, commitment=None, note=None
):
    lock_planner(employee)
    record = (
        WorkIntentionOccurrence.objects.select_for_update()
        .filter(employee=employee, pk=record_id)
        .first()
    )
    if record is None:
        raise ValidationError("Intention not found.")
    if version is None or record.version != version:
        raise RuntimeError("stale")
    if eligibility_reason(employee, record.date):
        raise ValidationError("Excluded intentions are read-only. Delete it instead.")
    values = _intention_values(record=record, location=location, commitment=commitment, note=note)
    today = company_today(employee.company)
    if scope == "one":
        series_id = record.series_id
        record.location = values["location"]
        record.commitment = values["commitment"]
        record.note = values["note"]
        record.series = None
        record.version += 1
        record.save(update_fields=[*values, "series", "version", "updated_at"])
        if series_id is not None:
            delete_empty_series(WorkIntentionSeries.objects.filter(pk=series_id))
        return [record]
    if record.date < today:
        raise ValidationError("Elapsed intentions cannot be bulk-rewritten.")
    if record.series_id is None:
        raise ValidationError("This intention is not part of a series.")
    series = WorkIntentionSeries.objects.select_for_update().get(pk=record.series_id)
    if scope == "future":
        new_series = WorkIntentionSeries.objects.create(
            employee=employee,
            location=values["location"],
            commitment=values["commitment"],
            note=values["note"],
            weekdays=series.weekdays,
            starts_on=record.date,
            ends_on=series.ends_on,
        )
        if series.starts_on < record.date:
            series.ends_on = record.date - timedelta(days=1)
            series.version += 1
            series.save(update_fields=["ends_on", "version"])
        records = list(
            WorkIntentionOccurrence.objects.select_for_update().filter(
                series=series, date__gte=record.date
            )
        )
        excluded = eligibility_reason_map(employee, [item.date for item in records])
        for item in records:
            item.series = new_series
            if item.date in excluded:
                item.version += 1
                item.save(update_fields=["series", "version", "updated_at"])
                continue
            item.location = values["location"]
            item.commitment = values["commitment"]
            item.note = values["note"]
            item.version += 1
            item.save(update_fields=["series", *values, "version", "updated_at"])
        delete_empty_series(WorkIntentionSeries.objects.filter(pk=series.pk))
        return records
    if scope == "series":
        series.location = values["location"]
        series.commitment = values["commitment"]
        series.note = values["note"]
        series.version += 1
        series.save(update_fields=[*values, "version"])
        records = list(
            WorkIntentionOccurrence.objects.select_for_update().filter(
                series=series, date__gte=today
            )
        )
        excluded = eligibility_reason_map(employee, [item.date for item in records])
        for item in records:
            if item.date in excluded:
                continue
            item.location = values["location"]
            item.commitment = values["commitment"]
            item.note = values["note"]
            item.version += 1
            item.save(update_fields=[*values, "version", "updated_at"])
        return records
    raise ValidationError("Edit scope must be one, future, or series.")


@transaction.atomic
def save_intentions(
    *, employee, start, end, location, commitment, note="", weekdays=None, replace=False
):
    values = _validated_intention_values(
        location=location,
        commitment=commitment,
        note=note,
    )
    location = values["location"]
    commitment = values["commitment"]
    note = values["note"]
    lock_planner(employee)
    planned = preview(employee=employee, start=start, end=end, weekdays=weekdays)
    series = None

    def materialize_series():
        nonlocal series
        if series is None:
            series = WorkIntentionSeries.objects.create(
                employee=employee,
                location=location,
                commitment=commitment,
                note=note,
                weekdays=list(weekdays or []),
                starts_on=start,
                ends_on=end,
            )
        return series

    existing = {
        occurrence.date: occurrence
        for occurrence in WorkIntentionOccurrence.objects.filter(
            employee=employee, date__range=(start, end)
        )
    }
    replaced_series_ids = set()
    created = []
    replaced = []
    for item in planned:
        if not item["eligible"]:
            continue
        occurrence = existing.get(item["date"])
        if occurrence is None:
            created.append(
                WorkIntentionOccurrence(
                    employee=employee,
                    date=item["date"],
                    location=location,
                    commitment=commitment,
                    note=note,
                    series=materialize_series(),
                )
            )
        elif replace:
            replaced_series_ids.add(occurrence.series_id)
            occurrence.location = location
            occurrence.commitment = commitment
            occurrence.note = note
            occurrence.series = materialize_series()
            occurrence.excluded_reason = ""
            occurrence.version += 1
            occurrence.save()
            replaced.append(occurrence)
    WorkIntentionOccurrence.objects.bulk_create(created)
    delete_empty_series(WorkIntentionSeries.objects.filter(pk__in=replaced_series_ids - {None}))
    return sorted(created + replaced, key=lambda occurrence: occurrence.date)


@transaction.atomic
def purge_intentions_for_period(period):
    """Remove private contents only after all fiscal finalization steps can commit."""
    # Planner writes lock the membership before its intentions, so take the memberships first here
    # too. The order matches the bulk membership actions in the admin.
    list(
        CompanyMembership.objects.select_for_update(no_key=True)
        .filter(company=period.company)
        .order_by("user_id", "pk")
        .values_list("pk", flat=True)
    )
    occurrences = WorkIntentionOccurrence.objects.filter(
        employee__company=period.company,
        date__range=(period.start_date, period.end_date),
    )
    count = occurrences.count()
    occurrences.delete()
    series_count = delete_empty_series(
        WorkIntentionSeries.objects.filter(employee__company=period.company)
    )
    return {"occurrences_purged": count, "series_purged": series_count}
