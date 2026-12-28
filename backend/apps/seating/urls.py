from django.urls import path

from apps.seating.views import (
    FloorCreateView,
    FloorDetailView,
    FloorPlanView,
    SeatBookingDetailView,
    SeatBookingView,
    SeatCreateView,
    SeatDetailView,
    SeatingEditorView,
    SeatMapView,
)

urlpatterns = [
    path("seating/map/", SeatMapView.as_view(), name="seat-map"),
    path("seating/bookings/", SeatBookingView.as_view(), name="seat-bookings"),
    path("seating/bookings/<int:pk>/", SeatBookingDetailView.as_view(), name="seat-booking-detail"),
    path("seating/editor/", SeatingEditorView.as_view(), name="seating-editor"),
    path("seating/floors/", FloorCreateView.as_view(), name="floor-create"),
    path("seating/floors/<int:pk>/", FloorDetailView.as_view(), name="floor-detail"),
    path("seating/floors/<int:pk>/plan/", FloorPlanView.as_view(), name="floor-plan"),
    path("seating/floors/<int:pk>/seats/", SeatCreateView.as_view(), name="seat-create"),
    path("seating/seats/<int:pk>/", SeatDetailView.as_view(), name="seat-detail"),
]
