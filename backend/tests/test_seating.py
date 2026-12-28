import os
from datetime import date, timedelta
from io import BytesIO
from pathlib import Path

import pytest
from django.core.files.storage import storages
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.db import DatabaseError, IntegrityError, transaction
from django.test import Client
from django.utils import timezone
from PIL import Image

from apps.accounts.models import Company, CompanyMembership, User
from apps.audit.models import AuditEvent
from apps.seating import services
from apps.seating.models import Floor, Seat, SeatBooking
from apps.work_logs.models import ApprovedLeave, BaseLocation, CompanyHoliday, RemoteWorkException

# The frozen company date is Friday 2026-07-24.
TODAY = "2026-07-24"
MONDAY = "2026-07-27"
MAP = "/api/v1/seating/map/"
BOOKINGS = "/api/v1/seating/bookings/"
EDITOR = "/api/v1/seating/editor/"
FLOORS = "/api/v1/seating/floors/"


def member(company, name, role=CompanyMembership.Role.EMPLOYEE):
    user = User.objects.create_user(
        email=f"{name.lower()}@{company.slug}.example.com", first_name=name, last_name="Person"
    )
    membership = CompanyMembership.objects.create(user=user, company=company, role=role)
    membership.client = Client()
    membership.client.force_login(user)
    return membership


class World:
    def __init__(self, slug):
        self.company = Company.objects.create(name=slug, slug=slug)
        self.location = BaseLocation.objects.create(company=self.company, name="HQ", code="hq")
        self.floor = Floor.objects.create(
            company=self.company, base_location=self.location, name="Floor 1"
        )
        self.a1 = Seat.objects.create(floor=self.floor, label="A1", x=10, y=20)
        self.a2 = Seat.objects.create(floor=self.floor, label="A2", x=30, y=20)
        self.ann = member(self.company, "Ann")
        self.bob = member(self.company, "Bob")
        self.hr = member(self.company, "Hana", CompanyMembership.Role.HR_ADMIN)


@pytest.fixture
def world(db):
    return World("yawn")


@pytest.fixture
def other(db):
    return World("other")


def send(membership, method, url, data=None):
    return getattr(membership.client, method)(url, data, content_type="application/json")


def book(membership, seat, day=MONDAY):
    return send(membership, "post", BOOKINGS, {"seat_id": seat.pk, "date": day})


def seat_payload(seat, **changes):
    seat.refresh_from_db()
    return {
        "label": seat.label,
        "x": str(seat.x),
        "y": str(seat.y),
        "is_active": seat.is_active,
        "version": seat.version,
        **changes,
    }


def floor_payload(floor, **changes):
    floor.refresh_from_db()
    return {
        "name": floor.name,
        "base_location_id": floor.base_location_id,
        "sort_order": floor.sort_order,
        "is_active": floor.is_active,
        "version": floor.version,
        **changes,
    }


def test_colleague_sees_name_only_and_gets_conflict_with_fresh_map(world):
    booked = book(world.ann, world.a1)
    assert booked.status_code == 200
    assert booked.json()["my_booking"]["seat_label"] == "A1"

    conflict = book(world.bob, world.a1)
    assert conflict.status_code == 409
    seats = {seat["label"]: seat for seat in conflict.json()["map"]["seats"]}
    assert seats["A1"]["is_taken"] and not seats["A1"]["is_mine"]
    assert seats["A1"]["occupant_name"] == "Ann Person"
    assert not seats["A2"]["is_taken"]
    assert "@" not in conflict.content.decode()


def test_map_never_falls_back_to_email_for_a_nameless_colleague(world):
    User.objects.filter(pk=world.ann.user_id).update(first_name="", last_name="")
    book(world.ann, world.a1)
    response = world.bob.client.get(MAP, {"date": MONDAY})
    assert response.json()["seats"][0]["is_taken"]
    assert response.json()["seats"][0]["occupant_name"] == ""
    assert "@" not in response.content.decode()


def test_move_keeps_one_booking_and_failed_move_keeps_old_seat(world):
    book(world.ann, world.a1)
    assert book(world.ann, world.a2).status_code == 200
    booking = SeatBooking.objects.get(employee=world.ann)
    assert booking.seat == world.a2
    moved = AuditEvent.objects.get(event_type="seating.booking_moved")
    assert moved.metadata["from_seat_id"] == world.a1.pk
    assert moved.metadata["seat_id"] == world.a2.pk

    book(world.bob, world.a1)
    assert book(world.ann, world.a1).status_code == 409
    booking.refresh_from_db()
    assert booking.seat == world.a2


def test_audit_failure_rolls_back_the_whole_move(world, monkeypatch):
    book(world.ann, world.a1)

    def fail(*args, **kwargs):
        raise DatabaseError("boom")

    monkeypatch.setattr(AuditEvent.objects, "bulk_create", fail)
    assert book(world.ann, world.a2).status_code == 503
    assert SeatBooking.objects.get().seat == world.a1


def test_database_race_loser_gets_conflict_not_error(world, monkeypatch):
    def lose(**kwargs):
        raise IntegrityError("duplicate key")

    monkeypatch.setattr("apps.seating.views.book_seat", lose)
    response = book(world.ann, world.a1)
    assert response.status_code == 409
    assert response.json()["map"]["seats"]


def test_database_constraints_hold_without_the_service(world):
    day = date(2026, 7, 27)
    SeatBooking.objects.create(employee=world.ann, seat=world.a1, date=day)
    for employee, seat in ((world.bob, world.a1), (world.ann, world.a2)):
        with pytest.raises(IntegrityError), transaction.atomic():
            SeatBooking.objects.create(employee=employee, seat=seat, date=day)
    with pytest.raises(IntegrityError), transaction.atomic():
        Seat.objects.create(floor=world.floor, label="Z", x=101, y=5)


@pytest.mark.parametrize(
    ("day", "status"),
    [
        ("2026-07-23", 400),  # yesterday
        (TODAY, 200),
        ("2026-07-25", 400),  # Saturday
        ("2026-08-07", 200),  # today + 14
        ("2026-08-10", 400),  # beyond the window
    ],
)
def test_booking_window_uses_company_date(world, day, status):
    assert book(world.ann, world.a1, day).status_code == status
    assert SeatBooking.objects.count() == (status == 200)


def test_every_eligibility_reason_has_a_code(world):
    span = {"effective_from": date(2026, 7, 27), "effective_to": date(2026, 7, 28)}
    ApprovedLeave.objects.create(employee=world.ann, **span)
    RemoteWorkException.objects.create(employee=world.ann, **span)
    CompanyHoliday.objects.create(company=world.company, date=date(2026, 7, 28), name="Day")
    for day, expected in {
        "2026-07-25": ["weekend"],
        "2026-07-27": ["leave", "remote_work"],
        "2026-07-28": ["holiday"],
    }.items():
        data = world.ann.client.get(MAP, {"date": day}).json()
        assert data["ineligible_reasons"] == expected


def test_holiday_and_leave_block_booking_but_not_release(world):
    book(world.ann, world.a1)
    booking = SeatBooking.objects.get()
    CompanyHoliday.objects.create(company=world.company, date=date(2026, 7, 28), name="Day")
    ApprovedLeave.objects.create(
        employee=world.ann, effective_from=date(2026, 7, 27), effective_to=date(2026, 7, 27)
    )
    assert book(world.ann, world.a1, "2026-07-28").status_code == 400
    assert book(world.ann, world.a2).status_code == 400
    assert world.ann.client.get(MAP, {"date": MONDAY}).json()["ineligible_reasons"] == ["leave"]
    assert send(world.ann, "delete", f"{BOOKINGS}{booking.pk}/").status_code == 204
    assert not SeatBooking.objects.exists()
    event = AuditEvent.objects.get(event_type="seating.booking_released")
    assert event.metadata["cause"] == "employee"


def test_past_booking_is_read_only_and_hides_colleagues(world):
    yesterday = date(2026, 7, 23)
    mine = SeatBooking.objects.create(employee=world.ann, seat=world.a1, date=yesterday)
    SeatBooking.objects.create(employee=world.bob, seat=world.a2, date=yesterday)
    data = world.ann.client.get(MAP, {"date": "2026-07-23"}).json()
    assert data["is_past"] and data["my_booking"]["seat_label"] == "A1"
    assert data["seats"] == [] and data["floors"] == []
    assert send(world.ann, "delete", f"{BOOKINGS}{mine.pk}/").status_code == 400
    assert SeatBooking.objects.filter(pk=mine.pk).exists()
    held = world.ann.client.get(BOOKINGS, {"date": "2026-07-23"}).json()["booking"]
    assert held["floor_name"] == "Floor 1"
    assert world.ann.client.get(BOOKINGS, {"date": TODAY}).json() == {"booking": None}


@pytest.mark.parametrize("model", ["membership", "user"])
def test_deactivated_holder_does_not_block_or_appear(world, model):
    book(world.ann, world.a1)
    if model == "membership":
        CompanyMembership.objects.filter(pk=world.ann.pk).update(is_active=False)
    else:
        User.objects.filter(pk=world.ann.user_id).update(is_active=False)
    seats = world.bob.client.get(MAP, {"date": MONDAY}).json()["seats"]
    assert not seats[0]["is_taken"] and seats[0]["occupant_name"] == ""
    editor = world.hr.client.get(EDITOR).json()
    assert editor["floors"][0]["upcoming_bookings"] == 0

    assert book(world.bob, world.a1).status_code == 200
    assert SeatBooking.objects.get().employee == world.bob
    event = AuditEvent.objects.get(event_type="seating.booking_released")
    assert event.metadata["cause"] == "holder_deactivated"


def test_other_company_is_invisible(world, other):
    book(other.ann, other.a1)
    booking = SeatBooking.objects.get()
    assert book(world.ann, other.a2).status_code == 404
    assert send(world.ann, "delete", f"{BOOKINGS}{booking.pk}/").status_code == 404
    assert send(world.bob, "delete", f"{BOOKINGS}{booking.pk}/").status_code == 404
    data = world.ann.client.get(MAP, {"date": MONDAY, "floor": other.floor.pk}).json()
    assert data["floor"]["id"] == world.floor.pk
    assert [floor["id"] for floor in data["floors"]] == [world.floor.pk]
    assert len(world.hr.client.get(EDITOR).json()["floors"]) == 1
    for url, payload in (
        (f"{FLOORS}{other.floor.pk}/", floor_payload(other.floor, name="Mine")),
        (f"/api/v1/seating/seats/{other.a1.pk}/", seat_payload(other.a1, label="Mine")),
    ):
        assert send(world.hr, "put", url, payload).status_code == 404
    assert (
        send(
            world.hr, "post", f"{FLOORS}{other.floor.pk}/seats/", {"label": "X", "x": 1, "y": 1}
        ).status_code
        == 404
    )
    foreign = {"name": "New", "base_location_id": other.location.pk, "sort_order": 0}
    assert send(world.hr, "post", FLOORS, foreign).status_code == 400


def test_a_colleague_cannot_release_my_seat(world):
    book(world.ann, world.a1)
    booking = SeatBooking.objects.get()
    assert send(world.bob, "delete", f"{BOOKINGS}{booking.pk}/").status_code == 404
    assert SeatBooking.objects.filter(pk=booking.pk).exists()


@pytest.mark.parametrize("role", ["employee", "manager"])
def test_only_hr_can_edit(world, role):
    CompanyMembership.objects.filter(pk=world.bob.pk).update(role=role)
    seat, floor = seat_payload(world.a1), floor_payload(world.floor)
    plan = f"{FLOORS}{world.floor.pk}/plan/"
    responses = [
        world.bob.client.get(EDITOR),
        send(world.bob, "post", FLOORS, floor),
        send(world.bob, "put", f"{FLOORS}{world.floor.pk}/", floor),
        send(world.bob, "post", f"{FLOORS}{world.floor.pk}/seats/", seat),
        send(world.bob, "put", f"/api/v1/seating/seats/{world.a1.pk}/", seat),
        send(world.bob, "put", plan, {}),
        send(world.bob, "delete", f"{plan}?version=1"),
    ]
    assert {response.status_code for response in responses} == {403}
    assert Client().get(MAP).status_code == 403


def test_hr_creates_and_edits_floor_and_seats(world):
    created = send(
        world.hr,
        "post",
        FLOORS,
        {"name": "Floor 2", "base_location_id": world.location.pk, "sort_order": 2},
    )
    assert created.status_code == 201
    url = f"{FLOORS}{created.json()['id']}/seats/"
    assert send(world.hr, "post", url, {"label": "B1", "x": 0, "y": 100}).status_code == 201
    assert send(world.hr, "post", url, {"label": "B1", "x": 1, "y": 1}).status_code == 400
    assert send(world.hr, "post", url, {"label": "B2", "x": 100.5, "y": 1}).status_code == 400
    assert send(world.hr, "post", url, {"label": "<b>x</b>", "x": 1, "y": 1}).status_code == 400

    seat_url = f"/api/v1/seating/seats/{world.a1.pk}/"
    payload = seat_payload(world.a1, x="55.50")
    assert send(world.hr, "put", seat_url, payload).status_code == 200
    assert send(world.hr, "put", seat_url, payload).status_code == 409
    world.a1.refresh_from_db()
    assert str(world.a1.x) == "55.50"
    duplicate = floor_payload(world.floor, name="Floor 2")
    assert send(world.hr, "put", f"{FLOORS}{world.floor.pk}/", duplicate).status_code == 400
    assert set(AuditEvent.objects.values_list("event_type", flat=True)) == {
        "seating.floor_created",
        "seating.seat_created",
        "seating.seat_updated",
    }


@pytest.mark.parametrize("target", ["seat", "floor"])
def test_retirement_needs_the_confirmed_count_and_keeps_history(world, target):
    past = SeatBooking.objects.create(employee=world.ann, seat=world.a1, date=date(2026, 7, 23))
    book(world.ann, world.a1)
    book(world.bob, world.a1, TODAY)
    floor = world.hr.client.get(EDITOR).json()["floors"][0]
    assert floor["upcoming_bookings"] == floor["seats"][0]["upcoming_bookings"] == 2

    if target == "seat":
        url, payload = f"/api/v1/seating/seats/{world.a1.pk}/", seat_payload(world.a1)
    else:
        url, payload = f"{FLOORS}{world.floor.pk}/", floor_payload(world.floor)
    payload["is_active"] = False
    assert send(world.hr, "put", url, {**payload, "expected_releases": 1}).status_code == 409
    assert SeatBooking.objects.count() == 3
    assert send(world.hr, "put", url, {**payload, "expected_releases": 2}).status_code == 200

    assert list(SeatBooking.objects.all()) == [past]
    released = AuditEvent.objects.filter(event_type="seating.booking_released")
    assert {event.metadata["cause"] for event in released} == {f"{target}_retired"}
    assert released.count() == 2
    stale = book(world.ann, world.a1)
    assert stale.status_code == 409
    assert "A1" not in [seat["label"] for seat in stale.json()["map"]["seats"]]

    restored = {**payload, "is_active": True, "version": payload["version"] + 1}
    assert send(world.hr, "put", url, restored).status_code == 200
    assert book(world.ann, world.a1).status_code == 200


def test_map_and_editor_do_not_query_per_seat(world, django_assert_max_num_queries):
    for number in range(20):
        seat = Seat.objects.create(floor=world.floor, label=f"S{number}", x=number, y=5)
        SeatBooking.objects.create(
            employee=member(world.company, f"P{number}"), seat=seat, date=date(2026, 7, 27)
        )
    with django_assert_max_num_queries(14):
        assert len(world.ann.client.get(MAP, {"date": MONDAY}).json()["seats"]) == 22
    with django_assert_max_num_queries(9):
        world.hr.client.get(EDITOR)


# Floor plans


def image_file(color="red", exif=False):
    image = Image.new("RGB", (60, 40), color)
    output = BytesIO()
    options = {}
    if exif:
        data = Image.Exif()
        data[0x010E] = "secret-gps"
        options["exif"] = data
    image.save(output, format="JPEG", **options)
    output.seek(0)
    output.name = "private name.jpg"
    return output


def upload_plan(world, upload, version=None):
    world.floor.refresh_from_db()
    # Django's client only builds multipart bodies for POST.
    from django.test.client import BOUNDARY, MULTIPART_CONTENT, encode_multipart

    body = encode_multipart(BOUNDARY, {"image": upload, "version": version or world.floor.version})
    return world.hr.client.put(
        f"{FLOORS}{world.floor.pk}/plan/", body, content_type=MULTIPART_CONTENT
    )


def stored_files():
    return [path for path in Path(storages["private"].location).rglob("*") if path.is_file()]


@pytest.mark.django_db(transaction=True)
def test_plan_is_sanitized_private_and_company_scoped():
    world, other = World("yawn"), World("other")
    assert upload_plan(world, image_file(exif=True)).status_code == 200
    [stored] = stored_files()
    assert b"secret-gps" not in stored.read_bytes()
    assert "private name" not in stored.name

    plan = world.ann.client.get(MAP).json()["floor"]["plan"]
    assert (plan["width"], plan["height"]) == (60, 40)
    assert stored.stem not in plan["path"]
    response = world.ann.client.get(plan["path"], headers={"Accept": "image/png"})
    assert response.status_code == 200
    assert response["Content-Type"] == "image/jpeg"
    assert response["Cache-Control"] == "private, no-store"
    assert response["X-Content-Type-Options"] == "nosniff"
    assert b"".join(response.streaming_content) == stored.read_bytes()

    assert Client().get(plan["path"]).status_code == 403
    assert other.ann.client.get(plan["path"]).status_code == 404
    assert other.hr.client.get(plan["path"]).status_code == 404
    Floor.objects.filter(pk=world.floor.pk).update(is_active=False)
    assert world.ann.client.get(plan["path"]).status_code == 404
    hr_response = world.hr.client.get(plan["path"])
    assert hr_response.status_code == 200
    hr_response.close()
    assert stored.stem not in str(list(AuditEvent.objects.values_list("metadata", flat=True)))


@pytest.mark.django_db(transaction=True)
def test_replacing_and_removing_a_plan_leaves_no_files(monkeypatch):
    world = World("yawn")
    upload_plan(world, image_file("red"))
    [first] = stored_files()
    assert upload_plan(world, image_file("blue")).status_code == 200
    [second] = stored_files()
    assert first != second

    assert upload_plan(world, image_file(), version=1).status_code == 409
    assert upload_plan(world, BytesIO(b"not an image")).status_code == 400
    assert stored_files() == [second]

    def fail(*args, **kwargs):
        raise DatabaseError("boom")

    with monkeypatch.context() as patch:
        patch.setattr(Floor, "save", fail)
        assert upload_plan(world, image_file()).status_code == 503
    assert stored_files() == [second]

    world.floor.refresh_from_db()
    url = f"{FLOORS}{world.floor.pk}/plan/?version={world.floor.version}"
    assert world.hr.client.delete(url).status_code == 200
    assert stored_files() == []
    assert world.ann.client.get(MAP).json()["floor"]["plan"] is None
    assert world.ann.client.get(f"{FLOORS}{world.floor.pk}/plan/").status_code == 404


@pytest.mark.django_db(transaction=True)
def test_interruption_after_commit_keeps_the_new_plan(monkeypatch):
    world = World("yawn")
    upload_plan(world, image_file("red"))

    storage_class = type(storages["private"])
    delete = storage_class.delete
    calls = []

    def abort_once(storage, name):
        calls.append(name)
        if len(calls) == 1:
            raise SystemExit(1)  # What a gunicorn worker timeout raises.
        delete(storage, name)

    with monkeypatch.context() as patch:
        patch.setattr(storage_class, "delete", abort_once)
        with pytest.raises(SystemExit):
            upload_plan(world, image_file("blue"))
    world.floor.refresh_from_db()
    assert world.floor.version == 3
    assert storages["private"].exists(world.floor.plan_key)


@pytest.mark.django_db(transaction=True)
def test_plan_file_stays_for_the_purge_when_its_use_is_unknown(monkeypatch):
    world = World("yawn")

    def fail(*args, **kwargs):
        raise DatabaseError("boom")

    with monkeypatch.context() as patch:
        patch.setattr(services, "_set_plan", fail)
        patch.setattr(Floor.objects, "filter", fail)
        with pytest.raises(DatabaseError):
            services.save_plan(
                membership=world.hr,
                floor_id=world.floor.pk,
                version=1,
                upload=SimpleUploadedFile("plan.jpg", image_file().read()),
            )
    assert len(stored_files()) == 1


@pytest.mark.django_db(transaction=True)
def test_purge_removes_only_old_unused_plan_files(monkeypatch):
    call_command("purge_orphan_floor_plans")  # No directory yet.
    world = World("yawn")
    upload_plan(world, image_file("red"))
    [orphan] = stored_files()
    storage_class = type(storages["private"])

    def unavailable(*args, **kwargs):
        raise OSError("storage down")

    with monkeypatch.context() as patch:
        patch.setattr(storage_class, "delete", unavailable)
        assert upload_plan(world, image_file("blue")).status_code == 200
    [current] = [path for path in stored_files() if path != orphan]
    fresh = orphan.with_name("fresh.jpg")
    fresh.write_bytes(b"upload in progress")

    now = timezone.now()
    for path, age in ((orphan, 2), (current, 2), (fresh, 0)):
        stamp = (now - timedelta(hours=age)).timestamp()
        os.utime(path, (stamp, stamp))
    call_command("purge_orphan_floor_plans")
    assert sorted(stored_files()) == sorted([current, fresh])


def test_window_constant_matches_the_message():
    assert services.BOOKING_DAYS_AHEAD == 14
