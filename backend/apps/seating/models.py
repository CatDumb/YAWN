from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django.db.models import Q

from apps.accounts.models import Company, CompanyMembership
from apps.work_logs.models import BaseLocation


class Floor(models.Model):
    company = models.ForeignKey(Company, on_delete=models.CASCADE, related_name="floors")
    base_location = models.ForeignKey(BaseLocation, on_delete=models.PROTECT, related_name="floors")
    name = models.CharField(max_length=100)
    sort_order = models.PositiveSmallIntegerField(default=0)
    is_active = models.BooleanField(default=True)
    # Random key in the private storage. Never expose it or write it to audit metadata.
    plan_key = models.CharField(max_length=200, blank=True)
    plan_width = models.PositiveIntegerField(null=True, blank=True)
    plan_height = models.PositiveIntegerField(null=True, blank=True)
    version = models.PositiveIntegerField(default=1)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["sort_order", "name", "pk"]
        constraints = [
            models.UniqueConstraint(
                fields=["base_location", "name"], name="seating_floor_location_name_unique"
            )
        ]

    def __str__(self):
        return self.name


class Seat(models.Model):
    floor = models.ForeignKey(Floor, on_delete=models.CASCADE, related_name="seats")
    label = models.CharField(max_length=20)
    # Percent of the plan's width and height, so positions survive any display size.
    x = models.DecimalField(
        max_digits=5, decimal_places=2, validators=[MinValueValidator(0), MaxValueValidator(100)]
    )
    y = models.DecimalField(
        max_digits=5, decimal_places=2, validators=[MinValueValidator(0), MaxValueValidator(100)]
    )
    is_active = models.BooleanField(default=True)
    version = models.PositiveIntegerField(default=1)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["label", "pk"]
        constraints = [
            models.UniqueConstraint(fields=["floor", "label"], name="seating_seat_label_unique"),
            models.CheckConstraint(
                condition=Q(x__gte=0, x__lte=100, y__gte=0, y__lte=100),
                name="seating_seat_position_percent",
            ),
        ]

    def __str__(self):
        return self.label


class SeatBooking(models.Model):
    seat = models.ForeignKey(Seat, on_delete=models.CASCADE, related_name="bookings")
    employee = models.ForeignKey(
        CompanyMembership, on_delete=models.CASCADE, related_name="seat_bookings"
    )
    date = models.DateField()
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["seat", "date"], name="seating_one_person_per_seat"),
            models.UniqueConstraint(
                fields=["employee", "date"], name="seating_one_seat_per_person"
            ),
        ]

    def __str__(self):
        return f"{self.seat} on {self.date}"
