from django.utils.html import strip_tags
from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers

from apps.work_logs.serializers import VersionRequestSerializer


class PlainTextField(serializers.CharField):
    def to_internal_value(self, data):
        value = super().to_internal_value(data)
        if strip_tags(value) != value:
            raise serializers.ValidationError("Use plain text.")
        return value


class SeatMapQuerySerializer(serializers.Serializer):
    date = serializers.DateField(required=False)
    floor = serializers.IntegerField(required=False, min_value=1)


class SeatBookingQuerySerializer(serializers.Serializer):
    date = serializers.DateField()


class SeatBookingRequestSerializer(serializers.Serializer):
    seat_id = serializers.IntegerField(min_value=1)
    date = serializers.DateField()


class FloorPlanSerializer(serializers.Serializer):
    path = serializers.CharField()
    width = serializers.IntegerField()
    height = serializers.IntegerField()


class FloorOptionSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()
    base_location = serializers.CharField(source="base_location.name")


class FloorWithPlanSerializer(FloorOptionSerializer):
    plan = serializers.SerializerMethodField()

    @extend_schema_field(FloorPlanSerializer(allow_null=True))
    def get_plan(self, floor):
        if not floor.plan_key:
            return None
        return {
            # The version makes a browser load the new image after a replacement.
            "path": f"/api/v1/seating/floors/{floor.pk}/plan/?v={floor.version}",
            "width": floor.plan_width,
            "height": floor.plan_height,
        }


class MapSeatSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    label = serializers.CharField()
    x = serializers.DecimalField(max_digits=5, decimal_places=2)
    y = serializers.DecimalField(max_digits=5, decimal_places=2)
    is_mine = serializers.BooleanField()
    is_taken = serializers.BooleanField()
    occupant_name = serializers.CharField(allow_blank=True)


class OwnBookingSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    date = serializers.DateField()
    seat_id = serializers.IntegerField()
    seat_label = serializers.CharField(source="seat.label")
    floor_id = serializers.IntegerField(source="seat.floor_id")
    floor_name = serializers.CharField(source="seat.floor.name")


class SeatMapSerializer(serializers.Serializer):
    date = serializers.DateField()
    first_date = serializers.DateField()
    last_date = serializers.DateField()
    is_past = serializers.BooleanField()
    ineligible_reasons = serializers.ListField(child=serializers.CharField())
    floors = FloorOptionSerializer(many=True)
    floor = FloorWithPlanSerializer(allow_null=True)
    seats = MapSeatSerializer(many=True)
    my_booking = OwnBookingSerializer(allow_null=True)


class OwnBookingResponseSerializer(serializers.Serializer):
    booking = OwnBookingSerializer(allow_null=True)


class SeatConflictSerializer(serializers.Serializer):
    detail = serializers.CharField()
    map = SeatMapSerializer()


class FloorCreateSerializer(serializers.Serializer):
    name = PlainTextField(max_length=100)
    base_location_id = serializers.IntegerField(min_value=1)
    sort_order = serializers.IntegerField(min_value=0, max_value=1000)


class RetirableUpdateSerializer(VersionRequestSerializer):
    is_active = serializers.BooleanField()
    expected_releases = serializers.IntegerField(
        min_value=0,
        default=0,
        help_text="Bookings the user was told a retirement releases. A mismatch returns 409.",
    )


class FloorUpdateSerializer(FloorCreateSerializer, RetirableUpdateSerializer):
    pass


class SeatCreateSerializer(serializers.Serializer):
    label = PlainTextField(max_length=20)
    x = serializers.DecimalField(max_digits=5, decimal_places=2, min_value=0, max_value=100)
    y = serializers.DecimalField(max_digits=5, decimal_places=2, min_value=0, max_value=100)


class SeatUpdateSerializer(SeatCreateSerializer, RetirableUpdateSerializer):
    pass


class PlanUploadSerializer(VersionRequestSerializer):
    image = serializers.FileField()


class EditorSeatSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    label = serializers.CharField()
    x = serializers.DecimalField(max_digits=5, decimal_places=2)
    y = serializers.DecimalField(max_digits=5, decimal_places=2)
    is_active = serializers.BooleanField()
    version = serializers.IntegerField()
    upcoming_bookings = serializers.IntegerField()


class EditorFloorSerializer(FloorWithPlanSerializer):
    base_location_id = serializers.IntegerField()
    sort_order = serializers.IntegerField()
    is_active = serializers.BooleanField()
    version = serializers.IntegerField()
    upcoming_bookings = serializers.IntegerField()
    seats = EditorSeatSerializer(many=True, source="editor_seats")


class BaseLocationOptionSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()


class SeatingEditorSerializer(serializers.Serializer):
    base_locations = BaseLocationOptionSerializer(many=True)
    floors = EditorFloorSerializer(many=True)


class SavedRowSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    version = serializers.IntegerField()
