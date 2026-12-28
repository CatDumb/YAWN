import logging
import uuid
from datetime import timedelta

from django.core.exceptions import ValidationError
from django.core.files.base import ContentFile
from django.core.files.storage import storages
from django.db import transaction
from django.db.models import Count, Q

from apps.accounts.models import Company, CompanyMembership, User
from apps.audit.models import AuditEvent
from apps.common.images import sanitize_image
from apps.seating.models import Floor, Seat, SeatBooking
from apps.work_logs.models import BaseLocation
from apps.work_logs.services import company_today, eligibility_reasons

logger = logging.getLogger("wio.seating")
BOOKING_DAYS_AHEAD = 14
PLAN_DIRECTORY = "floor-plans"
# Codes, so that the seat page can show the reason in the user's language.
REASON_CODES = {
    "Weekend": "weekend",
    "Public holiday": "holiday",
    "Approved leave": "leave",
    "Approved remote-work exception": "remote_work",
}


class SeatConflictError(RuntimeError):
    """The caller acted on a seat, floor or booking count that has since changed."""


def _active_holder(prefix=""):
    """Bookings of deactivated people stay stored, but never count and never block a seat."""
    return Q(
        **{
            f"{prefix}employee__is_active": True,
            f"{prefix}employee__user__is_active": True,
        }
    )


def _audit(*, actor, event_type, target, company_id, **metadata):
    return AuditEvent(
        actor=actor,
        event_type=f"seating.{event_type}",
        target_type=f"seating.{type(target).__name__}",
        target_id=str(target.pk),
        metadata={"company_id": company_id, **metadata},
    )


def _booking_metadata(booking):
    return {
        "date": str(booking.date),
        "seat_id": booking.seat_id,
        "employee_membership_id": booking.employee_id,
    }


def _lock_membership(membership, role=None):
    """Lock user, then membership, in the documented order and re-check access."""
    User.objects.select_for_update().get(pk=membership.user_id)
    locked = (
        CompanyMembership.objects.select_for_update(of=("self",))
        .select_related("company", "user")
        .filter(pk=membership.pk, is_active=True, user__is_active=True, company__is_active=True)
        .first()
    )
    if locked is None or (role and locked.role != role):
        raise ValidationError("An active membership with access is required.")
    return locked


def _lock_hr(membership):
    Company.objects.select_for_update().get(pk=membership.company_id)
    return _lock_membership(membership, CompanyMembership.Role.HR_ADMIN)


def _lock_floor(*, company_id, floor_id):
    """Every booking and edit takes this lock, so retirement and booking cannot interleave."""
    floor = Floor.objects.select_for_update().filter(pk=floor_id, company_id=company_id).first()
    if floor is None:
        raise SeatConflictError("This floor changed. Reload and retry.")
    return floor


def _check_version(row, version):
    if row.version != version:
        raise SeatConflictError("This item changed. Reload latest state and retry.")


# Employee side


def seat_window(company):
    today = company_today(company)
    return today, today + timedelta(days=BOOKING_DAYS_AHEAD)


def own_booking(employee, date):
    return (
        SeatBooking.objects.filter(employee=employee, date=date)
        .select_related("seat__floor")
        .first()
    )


def seat_map(*, employee, date, floor_id=None):
    first, last = seat_window(employee.company)
    if date > last:
        raise ValidationError("Seats can be booked up to 14 days ahead.")
    booking = own_booking(employee, date)
    # Past days show only the caller's own seat, not where colleagues sat.
    floors = (
        list(
            Floor.objects.filter(company=employee.company, is_active=True).select_related(
                "base_location"
            )
        )
        if date >= first
        else []
    )
    preferred = floor_id or (booking and booking.seat.floor_id)
    floor = next((item for item in floors if item.pk == preferred), None)
    if floor is None:
        same_base = (item for item in floors if item.base_location_id == employee.base_location_id)
        floor = next(same_base, floors[0] if floors else None)
    seats = []
    if floor:
        holders = {
            held.seat_id: held.employee
            for held in SeatBooking.objects.filter(
                _active_holder(), seat__floor=floor, date=date
            ).select_related("employee__user")
        }
        seats = list(floor.seats.filter(is_active=True))
        for seat in seats:
            holder = holders.get(seat.pk)
            seat.is_mine = bool(holder and holder.pk == employee.pk)
            seat.is_taken = holder is not None
            seat.occupant_name = holder.user.get_full_name() if holder else ""
    return {
        "date": date,
        "first_date": first,
        "last_date": last,
        "is_past": date < first,
        "ineligible_reasons": [
            REASON_CODES.get(reason, reason) for reason in eligibility_reasons(employee, date)
        ]
        if date >= first
        else [],
        "floors": floors,
        "floor": floor,
        "seats": seats,
        "my_booking": booking,
    }


@transaction.atomic
def book_seat(*, employee, seat, date):
    """Book the seat, or move the caller's booking for that date to it."""
    employee = _lock_membership(employee)
    first, last = seat_window(employee.company)
    if date < first:
        raise ValidationError("Past seat bookings are read-only.")
    if date > last:
        raise ValidationError("Seats can be booked up to 14 days ahead.")
    if reasons := eligibility_reasons(employee, date):
        raise ValidationError(f"This date is ineligible: {'; '.join(reasons)}.")
    floor = _lock_floor(company_id=employee.company_id, floor_id=seat.floor_id)
    if not floor.is_active or not Seat.objects.filter(pk=seat.pk, is_active=True).exists():
        raise SeatConflictError("This seat is no longer available. Choose another seat.")

    events = []
    holder = (
        SeatBooking.objects.filter(seat=seat, date=date).select_related("employee__user").first()
    )
    if holder and holder.employee_id == employee.pk:
        return holder
    if holder:
        if holder.employee.is_active and holder.employee.user.is_active:
            raise SeatConflictError("Someone else just took this seat. Choose another seat.")
        events.append(
            _audit(
                actor=employee.user,
                event_type="booking_released",
                target=holder,
                company_id=employee.company_id,
                cause="holder_deactivated",
                **_booking_metadata(holder),
            )
        )
        holder.delete()

    booking = SeatBooking.objects.select_for_update().filter(employee=employee, date=date).first()
    if booking:
        previous_seat_id = booking.seat_id
        booking.seat = seat
        booking.save(update_fields=["seat", "updated_at"])
        event = _audit(
            actor=employee.user,
            event_type="booking_moved",
            target=booking,
            company_id=employee.company_id,
            from_seat_id=previous_seat_id,
            **_booking_metadata(booking),
        )
    else:
        booking = SeatBooking.objects.create(employee=employee, seat=seat, date=date)
        event = _audit(
            actor=employee.user,
            event_type="seat_booked",
            target=booking,
            company_id=employee.company_id,
            **_booking_metadata(booking),
        )
    AuditEvent.objects.bulk_create([*events, event])
    return booking


@transaction.atomic
def release_seat(*, employee, booking_id):
    employee = _lock_membership(employee)
    booking = (
        SeatBooking.objects.select_for_update().filter(employee=employee, pk=booking_id).first()
    )
    if booking is None:
        raise SeatConflictError("This booking no longer exists. Reload the seat page.")
    if booking.date < company_today(employee.company):
        raise ValidationError("Past seat bookings are read-only.")
    _audit(
        actor=employee.user,
        event_type="booking_released",
        target=booking,
        company_id=employee.company_id,
        cause="employee",
        **_booking_metadata(booking),
    ).save()
    booking.delete()


# HR side


def _upcoming(company, prefix):
    return _active_holder(prefix) & Q(**{f"{prefix}date__gte": company_today(company)})


def editor_floors(company):
    """Floors with seats, each annotated with the bookings that a retirement would release."""
    seats = {}
    for seat in Seat.objects.filter(floor__company=company).annotate(
        upcoming_bookings=Count("bookings", filter=_upcoming(company, "bookings__"))
    ):
        seats.setdefault(seat.floor_id, []).append(seat)
    floors = list(Floor.objects.filter(company=company).select_related("base_location"))
    for floor in floors:
        floor.editor_seats = seats.get(floor.pk, [])
        floor.upcoming_bookings = sum(seat.upcoming_bookings for seat in floor.editor_seats)
    return floors


def _release_upcoming(*, actor, bookings, company, cause, expected):
    # Row locks make a booking that moved away in the meantime drop out of this set.
    bookings = bookings.filter(date__gte=company_today(company))
    locked = list(bookings.select_for_update(of=("self",)).order_by("pk"))
    visible = SeatBooking.objects.filter(
        _active_holder(), pk__in=[booking.pk for booking in locked]
    ).count()
    if visible != expected:
        raise SeatConflictError(
            "The number of affected bookings changed. Reload and confirm again."
        )
    AuditEvent.objects.bulk_create(
        [
            _audit(
                actor=actor,
                event_type="booking_released",
                target=booking,
                company_id=company.pk,
                cause=cause,
                **_booking_metadata(booking),
            )
            for booking in locked
        ]
    )
    SeatBooking.objects.filter(pk__in=[booking.pk for booking in locked]).delete()


def _saved_event(kind, row, was_active):
    if row.version == 1:
        return f"{kind}_created"
    if was_active and not row.is_active:
        return f"{kind}_retired"
    if row.is_active and not was_active:
        return f"{kind}_restored"
    return f"{kind}_updated"


@transaction.atomic
def save_floor(
    *,
    membership,
    name,
    base_location_id,
    sort_order,
    is_active=True,
    floor_id=None,
    version=None,
    expected_releases=0,
):
    hr = _lock_hr(membership)
    if not BaseLocation.objects.filter(pk=base_location_id, company=hr.company).exists():
        raise ValidationError("Choose a base location of your company.")
    if floor_id:
        floor = _lock_floor(company_id=hr.company_id, floor_id=floor_id)
        _check_version(floor, version)
        floor.version += 1
    else:
        floor = Floor(company=hr.company)
    was_active = floor.is_active
    if (
        Floor.objects.filter(base_location_id=base_location_id, name=name)
        .exclude(pk=floor.pk)
        .exists()
    ):
        raise ValidationError("A floor with this name already exists at this location.")
    if floor.pk and was_active and not is_active:
        _release_upcoming(
            actor=hr.user,
            bookings=SeatBooking.objects.filter(seat__floor=floor),
            company=hr.company,
            cause="floor_retired",
            expected=expected_releases,
        )
    floor.name = name
    floor.base_location_id = base_location_id
    floor.sort_order = sort_order
    floor.is_active = is_active
    floor.save()
    _audit(
        actor=hr.user,
        event_type=_saved_event("floor", floor, was_active),
        target=floor,
        company_id=hr.company_id,
        revision=floor.version,
    ).save()
    return floor


@transaction.atomic
def save_seat(
    *,
    membership,
    floor_id,
    label,
    x,
    y,
    is_active=True,
    seat_id=None,
    version=None,
    expected_releases=0,
):
    hr = _lock_hr(membership)
    floor = _lock_floor(company_id=hr.company_id, floor_id=floor_id)
    if seat_id:
        seat = Seat.objects.select_for_update().get(pk=seat_id, floor=floor)
        _check_version(seat, version)
        seat.version += 1
    else:
        seat = Seat(floor=floor)
    was_active = seat.is_active
    if Seat.objects.filter(floor=floor, label=label).exclude(pk=seat.pk).exists():
        raise ValidationError("This floor already has a seat with this label.")
    if seat.pk and was_active and not is_active:
        _release_upcoming(
            actor=hr.user,
            bookings=SeatBooking.objects.filter(seat=seat),
            company=hr.company,
            cause="seat_retired",
            expected=expected_releases,
        )
    seat.label = label
    seat.x = x
    seat.y = y
    seat.is_active = is_active
    seat.save()
    _audit(
        actor=hr.user,
        event_type=_saved_event("seat", seat, was_active),
        target=seat,
        company_id=hr.company_id,
        floor_id=floor.pk,
        revision=seat.version,
    ).save()
    return seat


def _delete_plan_file(key):
    """Best effort. purge_orphan_floor_plans removes whatever a failure leaves behind."""
    try:
        storages["private"].delete(key)
    except Exception as error:  # Storage backends raise provider-specific exceptions.
        logger.error("floor_plan_delete_failed", extra={"error_class": error.__class__.__name__})


@transaction.atomic
def _set_plan(*, membership, floor_id, version, key, width, height):
    hr = _lock_hr(membership)
    floor = _lock_floor(company_id=hr.company_id, floor_id=floor_id)
    _check_version(floor, version)
    old_key = floor.plan_key
    floor.plan_key = key
    floor.plan_width = width
    floor.plan_height = height
    floor.version += 1
    floor.save(update_fields=["plan_key", "plan_width", "plan_height", "version", "updated_at"])
    _audit(
        actor=hr.user,
        event_type="floor_plan_saved" if key else "floor_plan_removed",
        target=floor,
        company_id=hr.company_id,
        revision=floor.version,
    ).save()
    if old_key:
        transaction.on_commit(lambda: _delete_plan_file(old_key))
    return floor


def save_plan(*, membership, floor_id, version, upload):
    content, width, height = sanitize_image(upload)
    key = storages["private"].save(f"{PLAN_DIRECTORY}/{uuid.uuid4().hex}.jpg", ContentFile(content))
    try:
        return _set_plan(
            membership=membership,
            floor_id=floor_id,
            version=version,
            key=key,
            width=width,
            height=height,
        )
    except BaseException:
        # An interruption can also arrive after the commit, when the floor already uses the file.
        # If that is unknown, leave the file: purge_orphan_floor_plans removes it when unused.
        try:
            in_use = Floor.objects.filter(plan_key=key).exists()
        except Exception as error:
            logger.error("floor_plan_check_failed", extra={"error_class": error.__class__.__name__})
        else:
            if not in_use:
                _delete_plan_file(key)
        raise


def remove_plan(*, membership, floor_id, version):
    return _set_plan(
        membership=membership, floor_id=floor_id, version=version, key="", width=None, height=None
    )
