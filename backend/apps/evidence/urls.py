from django.urls import path

from apps.evidence.views import EvidenceImageView, RecordEvidenceDetailView, RecordEvidenceView

urlpatterns = [
    path("work-in-office/<int:pk>/evidence/", RecordEvidenceView.as_view(), name="record-evidence"),
    path(
        "work-in-office/<int:pk>/evidence/<int:image_pk>/",
        RecordEvidenceDetailView.as_view(),
        name="record-evidence-detail",
    ),
    path("evidence/<int:pk>/image/", EvidenceImageView.as_view(), name="evidence-image"),
]
