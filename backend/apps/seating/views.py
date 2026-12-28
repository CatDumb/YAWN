from django.core.exceptions import ValidationError
from django.core.files.storage import storages
from django.db import IntegrityError
from django.http import FileResponse, Http404
from django.shortcuts import get_object_or_404
from drf_spectacular.utils import OpenApiTypes, extend_schema
from rest_framework.exceptions import APIException, PermissionDenied
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import CompanyMembership
from apps.seating.models import Floor, Seat, SeatBooking
from apps.seating.serializers import (
    FloorCreateSerializer,
    FloorUpdateSerializer,
    OwnBookingResponseSerializer,
    PlanUploadSerializer,
    SavedRowSerializer,
    SeatBookingQuerySerializer,
    SeatBookingRequestSerializer,
    SeatConflictSerializer,
    SeatCreateSerializer,
    SeatingEditorSerializer,
    SeatMapQuerySerializer,
    SeatMapSerializer,
    SeatUpdateSerializer,
)
from apps.seating.services import (
    SeatConflictError,
    book_seat,
    editor_floors,
    own_booking,
    release_seat,
    remove_plan,
    save_floor,
    save_plan,
    save_seat,
    seat_map,
    seat_window,
)
from apps.work_logs.approvals import role_membership
from apps.work_logs.models import BaseLocation
from apps.work_logs.serializers import ErrorDetailSerializer, VersionRequestSerializer
from apps.work_logs.views import membership_for, safe_failure_response


class SeatingAPIView(APIView):
    """Shared error mapping, so every seating endpoint answers the same way."""

    def handle_exception(self, error):
        if isinstance(error, ValidationError):
            return Response({"detail": error.messages[0]}, status=400)
        if isinstance(error, SeatConflictError):
            return Response({"detail": str(error)}, status=409)
        if isinstance(error, IntegrityError):
            return Response({"detail": "This item changed. Reload and retry."}, status=409)
        if isinstance(error, (APIException, Http404)):
            return super().handle_exception(error)
        return safe_failure_response(
            "Seating is temporarily unavailable. Try again later.",
            event_type="seating_request_failed",
            error=error,
        )

    def validated(self, serializer_class, data):
        serializer = serializer_class(data=data)
        serializer.is_valid(raise_exception=True)
        return serializer.validated_data

    def hr_membership(self):
        try:
            return role_membership(
                self.request.user, CompanyMembership.Role.HR_ADMIN, label="HR/admin"
            )
        except ValidationError as error:
            raise PermissionDenied(error.messages[0]) from error


class SeatMapView(SeatingAPIView):
    @extend_schema(parameters=[SeatMapQuerySerializer], responses=SeatMapSerializer)
    def get(self, request):
        employee = membership_for(request.user)
        query = self.validated(SeatMapQuerySerializer, request.query_params)
        data = seat_map(
            employee=employee,
            date=query.get("date") or seat_window(employee.company)[0],
            floor_id=query.get("floor"),
        )
        return Response(SeatMapSerializer(data).data)


class SeatBookingView(SeatingAPIView):
    @extend_schema(parameters=[SeatBookingQuerySerializer], responses=OwnBookingResponseSerializer)
    def get(self, request):
        employee = membership_for(request.user)
        query = self.validated(SeatBookingQuerySerializer, request.query_params)
        booking = own_booking(employee, query["date"])
        return Response(OwnBookingResponseSerializer({"booking": booking}).data)

    @extend_schema(
        request=SeatBookingRequestSerializer,
        responses={
            200: SeatMapSerializer,
            400: ErrorDetailSerializer,
            409: SeatConflictSerializer,
        },
    )
    def post(self, request):
        employee = membership_for(request.user)
        data = self.validated(SeatBookingRequestSerializer, request.data)
        seat = get_object_or_404(
            Seat.objects.filter(floor__company_id=employee.company_id), pk=data["seat_id"]
        )
        conflict = None
        try:
            book_seat(employee=employee, seat=seat, date=data["date"])
        except SeatConflictError as error:
            conflict = str(error)
        except IntegrityError:
            conflict = "Someone else just took this seat. Choose another seat."
        fresh = SeatMapSerializer(
            seat_map(employee=employee, date=data["date"], floor_id=seat.floor_id)
        ).data
        if conflict:
            return Response({"detail": conflict, "map": fresh}, status=409)
        return Response(fresh)


class SeatBookingDetailView(SeatingAPIView):
    @extend_schema(responses={204: None, 400: ErrorDetailSerializer, 409: ErrorDetailSerializer})
    def delete(self, request, pk):
        employee = membership_for(request.user)
        get_object_or_404(SeatBooking.objects.filter(employee=employee), pk=pk)
        release_seat(employee=employee, booking_id=pk)
        return Response(status=204)


class SeatingEditorView(SeatingAPIView):
    @extend_schema(responses=SeatingEditorSerializer)
    def get(self, request):
        company = self.hr_membership().company
        data = {
            "base_locations": BaseLocation.objects.filter(company=company).order_by("name"),
            "floors": editor_floors(company),
        }
        return Response(SeatingEditorSerializer(data).data)


class FloorCreateView(SeatingAPIView):
    @extend_schema(request=FloorCreateSerializer, responses={201: SavedRowSerializer})
    def post(self, request):
        membership = self.hr_membership()
        data = self.validated(FloorCreateSerializer, request.data)
        floor = save_floor(membership=membership, **data)
        return Response(SavedRowSerializer(floor).data, status=201)


class FloorDetailView(SeatingAPIView):
    @extend_schema(
        request=FloorUpdateSerializer,
        responses={200: SavedRowSerializer, 409: ErrorDetailSerializer},
    )
    def put(self, request, pk):
        membership = self.hr_membership()
        get_object_or_404(Floor, pk=pk, company_id=membership.company_id)
        data = self.validated(FloorUpdateSerializer, request.data)
        floor = save_floor(membership=membership, floor_id=pk, **data)
        return Response(SavedRowSerializer(floor).data)


class SeatCreateView(SeatingAPIView):
    @extend_schema(request=SeatCreateSerializer, responses={201: SavedRowSerializer})
    def post(self, request, pk):
        membership = self.hr_membership()
        get_object_or_404(Floor, pk=pk, company_id=membership.company_id)
        data = self.validated(SeatCreateSerializer, request.data)
        seat = save_seat(membership=membership, floor_id=pk, **data)
        return Response(SavedRowSerializer(seat).data, status=201)


class SeatDetailView(SeatingAPIView):
    @extend_schema(
        request=SeatUpdateSerializer,
        responses={200: SavedRowSerializer, 409: ErrorDetailSerializer},
    )
    def put(self, request, pk):
        membership = self.hr_membership()
        seat = get_object_or_404(Seat, pk=pk, floor__company_id=membership.company_id)
        data = self.validated(SeatUpdateSerializer, request.data)
        seat = save_seat(membership=membership, floor_id=seat.floor_id, seat_id=pk, **data)
        return Response(SavedRowSerializer(seat).data)


class FloorPlanView(SeatingAPIView):
    def perform_content_negotiation(self, request, force=False):
        # Browsers may ask for images only, which no API renderer offers.
        return super().perform_content_negotiation(request, force=True)

    @extend_schema(responses={(200, "image/jpeg"): OpenApiTypes.BINARY})
    def get(self, request, pk):
        membership = membership_for(request.user)
        floors = Floor.objects.filter(company_id=membership.company_id).exclude(plan_key="")
        if membership.role != CompanyMembership.Role.HR_ADMIN:
            floors = floors.filter(is_active=True)
        floor = get_object_or_404(floors, pk=pk)
        try:
            image = storages["private"].open(floor.plan_key)
        except FileNotFoundError as error:
            raise Http404 from error
        response = FileResponse(image, content_type="image/jpeg", filename="floor-plan.jpg")
        response["Cache-Control"] = "private, no-store"
        response["X-Content-Type-Options"] = "nosniff"
        return response

    @extend_schema(
        request={"multipart/form-data": PlanUploadSerializer},
        responses={200: SavedRowSerializer, 409: ErrorDetailSerializer},
    )
    def put(self, request, pk):
        membership = self.hr_membership()
        get_object_or_404(Floor, pk=pk, company_id=membership.company_id)
        data = self.validated(PlanUploadSerializer, request.data)
        floor = save_plan(
            membership=membership, floor_id=pk, version=data["version"], upload=data["image"]
        )
        return Response(SavedRowSerializer(floor).data)

    @extend_schema(
        parameters=[VersionRequestSerializer],
        responses={200: SavedRowSerializer, 409: ErrorDetailSerializer},
    )
    def delete(self, request, pk):
        membership = self.hr_membership()
        get_object_or_404(Floor, pk=pk, company_id=membership.company_id)
        data = self.validated(VersionRequestSerializer, request.query_params)
        floor = remove_plan(membership=membership, floor_id=pk, version=data["version"])
        return Response(SavedRowSerializer(floor).data)
