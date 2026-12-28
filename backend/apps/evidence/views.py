from django.core.exceptions import ValidationError as DjangoValidationError
from django.http import Http404, HttpResponse, JsonResponse
from django.shortcuts import get_object_or_404
from drf_spectacular.utils import OpenApiTypes, extend_schema
from rest_framework import status
from rest_framework.parsers import MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.common.images import MAX_UPLOAD_BYTES
from apps.evidence.models import EvidenceHold
from apps.evidence.serializers import (
    EvidenceErrorSerializer,
    EvidenceListSerializer,
    EvidenceUploadSerializer,
)
from apps.evidence.services import (
    EDITABLE_STATES,
    add_image,
    audit_view,
    read_image,
    remove_image,
    visible_images,
    visible_records,
)
from apps.work_logs.models import WorkInOfficeRecord
from apps.work_logs.views import membership_for, safe_failure_response

# The file limit plus room for multipart headers.
MAX_BODY_BYTES = MAX_UPLOAD_BYTES + 64 * 1024
ERROR_STATUS = {"too_large": 413, "rate_limited": 429}
UNAVAILABLE = "Evidence is temporarily unavailable. Try again later."


def evidence_page(membership, record):
    owned = record.employee_id == membership.pk
    return EvidenceListSerializer(
        {
            "results": visible_images(membership).filter(record=record).with_purge_after(),
            "can_edit": owned and record.review_state in EDITABLE_STATES,
            "held": EvidenceHold.objects.filter(record=record).exists(),
        }
    ).data


def change_response(change, *, event_type):
    """Run one owner change. Returns an error response, or None when it worked."""
    try:
        change()
    except RuntimeError:
        return Response(
            {"detail": "Record changed. Reload latest state and retry.", "code": "stale"},
            status=status.HTTP_409_CONFLICT,
        )
    except DjangoValidationError as error:
        code = getattr(error, "code", None) or "locked"
        return Response(
            {"detail": error.messages[0], "code": code}, status=ERROR_STATUS.get(code, 400)
        )
    except Exception as error:
        return safe_failure_response(UNAVAILABLE, event_type=event_type, error=error)
    return None


class RecordEvidenceView(APIView):
    parser_classes = [MultiPartParser]

    def dispatch(self, request, *args, **kwargs):
        # Session authentication reads the body for its CSRF check, so refuse before that.
        # Without a Content-Length Django treats the body as empty.
        if int(request.META.get("CONTENT_LENGTH") or 0) > MAX_BODY_BYTES:
            return JsonResponse(
                {"detail": "Image must be 5 MB or smaller.", "code": "too_large"}, status=413
            )
        return super().dispatch(request, *args, **kwargs)

    @extend_schema(responses=EvidenceListSerializer)
    def get(self, request, pk):
        membership = membership_for(request.user)
        record = get_object_or_404(visible_records(membership), pk=pk)
        return Response(evidence_page(membership, record))

    @extend_schema(
        request={"multipart/form-data": EvidenceUploadSerializer},
        responses={
            201: EvidenceListSerializer,
            400: EvidenceErrorSerializer,
            409: EvidenceErrorSerializer,
            413: EvidenceErrorSerializer,
            429: EvidenceErrorSerializer,
        },
    )
    def post(self, request, pk):
        membership = membership_for(request.user)
        record = get_object_or_404(WorkInOfficeRecord, pk=pk, employee=membership)
        serializer = EvidenceUploadSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        failure = change_response(
            lambda: add_image(
                owner=membership,
                actor=request.user,
                record_id=pk,
                upload=serializer.validated_data["image"],
            ),
            event_type="evidence_upload_failed",
        )
        return failure or Response(
            evidence_page(membership, record), status=status.HTTP_201_CREATED
        )


class RecordEvidenceDetailView(APIView):
    @extend_schema(
        responses={204: None, 400: EvidenceErrorSerializer, 409: EvidenceErrorSerializer}
    )
    def delete(self, request, pk, image_pk):
        membership = membership_for(request.user)
        get_object_or_404(
            visible_images(membership), pk=image_pk, record=pk, record__employee=membership
        )
        failure = change_response(
            lambda: remove_image(
                owner=membership, actor=request.user, record_id=pk, image_id=image_pk
            ),
            event_type="evidence_remove_failed",
        )
        return failure or Response(status=status.HTTP_204_NO_CONTENT)


class EvidenceImageView(APIView):
    @extend_schema(responses={(200, "image/jpeg"): OpenApiTypes.BINARY})
    def get(self, request, pk):
        membership = membership_for(request.user)
        image = get_object_or_404(visible_images(membership).select_related("record"), pk=pk)
        try:
            content = read_image(image)
            if image.record.employee_id != membership.pk:
                audit_view(actor=request.user, membership=membership, image=image)
        except FileNotFoundError as error:
            raise Http404 from error
        except Exception as error:
            return safe_failure_response(
                UNAVAILABLE, event_type="evidence_view_failed", error=error
            )
        response = HttpResponse(content, content_type="image/jpeg")
        response["Content-Disposition"] = f'inline; filename="evidence-{image.pk}.jpg"'
        response["Cache-Control"] = "private, no-store"
        response["X-Content-Type-Options"] = "nosniff"
        return response
