from concurrent.futures import ThreadPoolExecutor
from datetime import date
from threading import Barrier

import pytest
from django.db import close_old_connections, connection

from apps.seating.models import Floor, Seat, SeatBooking
from tests.test_seating import MONDAY, World, book, member, seat_payload, send

pytestmark = pytest.mark.django_db(transaction=True)


@pytest.fixture
def world(transactional_db):
    if connection.vendor != "postgresql":
        pytest.skip("SQLite does not take row locks.")
    return World("yawn")


def together(*calls):
    """Run every call at the same moment on its own connection."""
    barrier = Barrier(len(calls))

    def run(call):
        close_old_connections()
        try:
            barrier.wait(timeout=10)
            return call().status_code
        finally:
            connection.close()

    with ThreadPoolExecutor(max_workers=len(calls)) as executor:
        return list(executor.map(run, calls))


def test_one_winner_when_many_people_pick_the_same_seat(world):
    people = [member(world.company, f"P{number}") for number in range(8)]
    for _ in range(5):
        SeatBooking.objects.all().delete()
        codes = together(*[lambda person=person: book(person, world.a1) for person in people])
        assert sorted(codes) == [200] + [409] * 7
        assert SeatBooking.objects.count() == 1


def test_one_person_picking_two_seats_at_once_holds_one(world):
    second_floor = Floor.objects.create(
        company=world.company, base_location=world.location, name="Floor 2"
    )
    b1 = Seat.objects.create(floor=second_floor, label="B1", x=1, y=1)
    for _ in range(5):
        SeatBooking.objects.all().delete()
        codes = together(lambda: book(world.ann, world.a1), lambda: book(world.ann, b1))
        assert codes == [200, 200]  # The later one is a move.
        assert SeatBooking.objects.filter(employee=world.ann).count() == 1


def test_swapping_seats_across_floors_does_not_deadlock(world):
    second_floor = Floor.objects.create(
        company=world.company, base_location=world.location, name="Floor 2"
    )
    b1 = Seat.objects.create(floor=second_floor, label="B1", x=1, y=1)
    book(world.ann, world.a1)
    book(world.bob, b1)
    for _ in range(5):
        codes = together(lambda: book(world.ann, b1), lambda: book(world.bob, world.a1))
        assert codes == [409, 409]
    assert SeatBooking.objects.get(employee=world.ann).seat == world.a1
    assert SeatBooking.objects.get(employee=world.bob).seat == b1


def test_retirement_racing_a_booking_never_leaves_a_booking_on_a_retired_seat(world):
    url = f"/api/v1/seating/seats/{world.a1.pk}/"
    for _ in range(8):
        SeatBooking.objects.all().delete()
        Seat.objects.filter(pk=world.a1.pk).update(is_active=True)
        payload = seat_payload(world.a1, is_active=False, expected_releases=0)
        booked, retired = together(
            lambda: book(world.ann, world.a1),
            lambda payload=payload: send(world.hr, "put", url, payload),
        )
        assert sorted([booked, retired]) == [200, 409]
        world.a1.refresh_from_db()
        held = SeatBooking.objects.filter(seat=world.a1, date=date.fromisoformat(MONDAY)).exists()
        assert held == world.a1.is_active == (booked == 200)
