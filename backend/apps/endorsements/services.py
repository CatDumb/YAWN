from collections import Counter
from itertools import islice

from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Exists, OuterRef, Q
from django.db.models.functions import Lower

from apps.accounts.models import CompanyMembership
from apps.audit.models import AuditEvent
from apps.common.text import fold_text
from apps.endorsements.models import Endorsement
from apps.work_logs.approvals import _locked_actor_scope, _owned_claims
from apps.work_logs.models import FiscalPeriod, WorkInOfficeRecord
from apps.work_logs.services import current_time, lock_wio_period

MAX_TAGS = 5
SEARCH_LIMIT = 10
# Not the WIO record: its timeline shows raw metadata to the employee.
AUDIT_TARGET = "endorsements.Endorsement"
TAGGABLE_STATES = {
    WorkInOfficeRecord.ReviewState.DRAFT,
    WorkInOfficeRecord.ReviewState.REJECTED,
    WorkInOfficeRecord.ReviewState.PENDING,
    WorkInOfficeRecord.ReviewState.PENDING_ASSIGNMENT,
}


def _closed_periods(company):
    """Periods in which lock_wio_period refuses changes."""
    return FiscalPeriod.objects.filter(company=company).filter(
        Q(state=FiscalPeriod.State.FINAL)
        | Q(reconciliation_cutoff__lt=current_time(), reopened_at__isnull=True)
    )


def visible_requests(colleague):
    """Tags this person may see: never a draft, never a record that is not in-office."""
    return (
        Endorsement.objects.filter(
            colleague=colleague,
            record__employee__company=colleague.company,
            record__location_choice=WorkInOfficeRecord.LocationChoice.IN_OFFICE,
        )
        .exclude(record__review_state=WorkInOfficeRecord.ReviewState.DRAFT)
        .annotate(
            is_closed=Exists(
                _closed_periods(colleague.company).filter(
                    start_date__lte=OuterRef("record__work_date"),
                    end_date__gte=OuterRef("record__work_date"),
                )
            )
        )
        .select_related("record__employee__user")
    )


def unanswered_requests(colleague):
    return visible_requests(colleague).filter(state=Endorsement.State.REQUESTED, is_closed=False)


def active_colleagues(member):
    return (
        CompanyMembership.objects.filter(
            company=member.company, is_active=True, user__is_active=True
        )
        .exclude(pk=member.pk)
        .select_related("user", "base_location")
    )


def search_colleagues(member, query):
    """Match every word of the query against names. Never match or return an email address."""
    words = fold_text(query).split()
    colleagues = active_colleagues(member).order_by(
        Lower("user__first_name"), Lower("user__last_name"), "pk"
    )
    matches = (
        person
        for person in colleagues
        if all(word in fold_text(person.user.get_full_name()) for word in words)
    )
    # One extra row shows whether the last result shares its name with a hidden one.
    people = list(islice(matches, SEARCH_LIMIT + 1))

    def name_key(person):
        return person.user.get_full_name().casefold()

    def place_key(person):
        return name_key(person), person.base_location_id

    names = Counter(map(name_key, people))
    places = Counter(map(place_key, people))
    results = []
    for person in people[:SEARCH_LIMIT]:
        same_name = names[name_key(person)] > 1
        location = person.base_location.name if same_name and person.base_location else None
        ending = None
        if places[place_key(person)] > 1:
            # At most half of the part before "@", so a short address is not given away.
            local_part = person.user.email.split("@")[0]
            ending = local_part[(len(local_part) + 1) // 2 :][-3:]
        results.append(
            {
                "id": person.pk,
                "name": person.user.get_full_name(),
                "location": location,
                "email_ending": ending or None,
            }
        )
    return results


def _audit(*, actor, event, endorsement, record, from_state, to_state, **metadata):
    membership = CompanyMembership.objects.filter(
        user=actor, company=record.employee.company, is_active=True
    ).first()
    AuditEvent.objects.create(
        actor=actor,
        event_type=f"endorsements.{event}",
        target_type=AUDIT_TARGET,
        target_id=str(endorsement.pk),
        metadata={
            "record_id": record.pk,
            "work_date": str(record.work_date),
            "colleague_membership_id": endorsement.colleague_id,
            "actor_role": membership.role if membership else "superuser",
            "actor_company_id": record.employee.company_id,
            "from_state": from_state,
            "to_state": to_state,
            **metadata,
        },
    )


def _with_history(endorsements):
    endorsements = list(endorsements.select_related("colleague__user"))
    history = {str(endorsement.pk): [] for endorsement in endorsements}
    for event in AuditEvent.objects.filter(
        target_type=AUDIT_TARGET, target_id__in=history
    ).order_by("pk"):
        history[event.target_id].append(
            {"state": event.metadata["to_state"], "at": event.created_at}
        )
    for endorsement in endorsements:
        endorsement.history = history[str(endorsement.pk)]
    return endorsements


def owner_summary(*, owner, record_id):
    record = WorkInOfficeRecord.objects.get(pk=record_id, employee=owner)
    is_open = (
        not _closed_periods(owner.company)
        .filter(start_date__lte=record.work_date, end_date__gte=record.work_date)
        .exists()
    )
    endorsements = _with_history(record.endorsements)
    for endorsement in endorsements:
        endorsement.can_remove = is_open and endorsement.state == Endorsement.State.REQUESTED
    return {
        "can_tag": (
            is_open
            and record.location_choice == WorkInOfficeRecord.LocationChoice.IN_OFFICE
            and record.review_state in TAGGABLE_STATES
            and len(endorsements) < MAX_TAGS
        ),
        "results": endorsements,
    }


def manager_summary(*, manager, record_id):
    return _with_history(_owned_claims(manager).get(pk=record_id).endorsements)


def _lock_member(*, member, work_date):
    lock_wio_period(company_id=member.company_id, work_date=work_date)
    return _locked_actor_scope(membership=member, role=member.role, label="company")


def _lock_own_record(*, owner, record_id):
    own_records = WorkInOfficeRecord.objects.filter(pk=record_id, employee=owner)
    owner = _lock_member(member=owner, work_date=own_records.get().work_date)
    return owner, own_records.select_for_update().get()


@transaction.atomic
def tag_colleagues(*, owner, record_id, colleague_ids):
    """Ask colleagues to endorse. All or none; people already tagged stay as they are."""
    owner, record = _lock_own_record(owner=owner, record_id=record_id)
    if (
        record.location_choice != WorkInOfficeRecord.LocationChoice.IN_OFFICE
        or record.review_state not in TAGGABLE_STATES
    ):
        raise ValidationError("Colleagues can only be tagged on an open in-office record.")
    if owner.pk in colleague_ids:
        raise ValidationError("You cannot tag yourself.")
    tagged_ids = set(record.endorsements.values_list("colleague_id", flat=True))
    new_ids = set(colleague_ids) - tagged_ids
    if len(tagged_ids) + len(new_ids) > MAX_TAGS:
        raise ValidationError(f"Tag at most {MAX_TAGS} colleagues.")
    colleagues = list(active_colleagues(owner).filter(pk__in=new_ids).order_by("pk"))
    if len(colleagues) != len(new_ids):
        raise ValidationError("Choose active colleagues from your company.")
    for colleague in colleagues:
        endorsement = Endorsement.objects.create(record=record, colleague=colleague)
        _audit(
            actor=owner.user,
            event="requested",
            endorsement=endorsement,
            record=record,
            from_state=None,
            to_state=endorsement.state,
        )


@transaction.atomic
def remove_tag(*, owner, record_id, endorsement_id):
    owner, record = _lock_own_record(owner=owner, record_id=record_id)
    endorsement = record.endorsements.select_for_update().get(pk=endorsement_id)
    if endorsement.state != Endorsement.State.REQUESTED:
        raise RuntimeError("answered")
    _delete(endorsement, actor=owner.user, record=record, cause="owner")


def clear_tags(*, record, actor, cause):
    """Drop every tag of a record that stops being in-office. The caller holds the record lock."""
    for endorsement in record.endorsements.select_for_update():
        _delete(endorsement, actor=actor, record=record, cause=cause)


def _delete(endorsement, *, actor, record, cause):
    _audit(
        actor=actor,
        event="removed",
        endorsement=endorsement,
        record=record,
        from_state=endorsement.state,
        to_state=None,
        cause=cause,
    )
    endorsement.delete()


@transaction.atomic
def answer_request(*, colleague, endorsement_id, state):
    """Set the colleague's answer. Repeating the current answer changes nothing."""
    work_date = visible_requests(colleague).get(pk=endorsement_id).record.work_date
    colleague = _lock_member(member=colleague, work_date=work_date)
    endorsement = visible_requests(colleague).select_for_update(of=("self",)).get(pk=endorsement_id)
    previous = endorsement.state
    if previous != state:
        endorsement.state = state
        endorsement.save(update_fields=["state", "updated_at"])
        _audit(
            actor=colleague.user,
            event=state,
            endorsement=endorsement,
            record=endorsement.record,
            from_state=previous,
            to_state=state,
        )
