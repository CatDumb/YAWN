from django.core.exceptions import ObjectDoesNotExist
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db.models import Case, Value, When
from django.http import Http404
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import CompanyMembership
from apps.endorsements.models import Endorsement
from apps.endorsements.serializers import (
    ClaimEndorsementSerializer,
    ColleagueQuerySerializer,
    ColleagueSerializer,
    EndorsementCountSerializer,
    EndorsementRequestPageSerializer,
    OwnerSummarySerializer,
    TagColleaguesSerializer,
)
from apps.endorsements.services import (
    answer_request,
    manager_summary,
    owner_summary,
    remove_tag,
    search_colleagues,
    tag_colleagues,
    unanswered_requests,
    visible_requests,
)
from apps.work_logs.approvals import role_membership
from apps.work_logs.serializers import ErrorDetailSerializer
from apps.work_logs.views import membership_for, positive_page_number, safe_failure_response

PAGE_SIZE = 50


def change(service, **arguments):
    """Run one service and return the error response, or None when it succeeded."""
    try:
        service(**arguments)
    except ObjectDoesNotExist as error:
        raise Http404 from error
    except RuntimeError:
        return Response({"detail": "This colleague has already answered."}, status=409)
    except DjangoValidationError as error:
        return Response({"detail": error.messages[0]}, status=400)
    except Exception as error:
        return safe_failure_response(
            "Endorsements are temporarily unavailable. Try again later.",
            event_type="endorsement_change_failed",
            error=error,
        )
    return None


class ColleagueSearchView(APIView):
    @extend_schema(parameters=[ColleagueQuerySerializer], responses=ColleagueSerializer(many=True))
    def get(self, request):
        member = membership_for(request.user)
        query = ColleagueQuerySerializer(data=request.query_params)
        query.is_valid(raise_exception=True)
        return Response(search_colleagues(member, query.validated_data["q"]))


class RecordEndorsementsView(APIView):
    def _summary(self, owner, pk):
        try:
            return Response(OwnerSummarySerializer(owner_summary(owner=owner, record_id=pk)).data)
        except ObjectDoesNotExist as error:
            raise Http404 from error

    @extend_schema(responses=OwnerSummarySerializer)
    def get(self, request, pk):
        return self._summary(membership_for(request.user), pk)

    @extend_schema(
        request=TagColleaguesSerializer,
        responses={200: OwnerSummarySerializer, 400: ErrorDetailSerializer},
    )
    def post(self, request, pk):
        owner = membership_for(request.user)
        serializer = TagColleaguesSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        failure = change(tag_colleagues, owner=owner, record_id=pk, **serializer.validated_data)
        return failure or self._summary(owner, pk)


class RecordEndorsementView(APIView):
    @extend_schema(responses={204: None, 409: ErrorDetailSerializer})
    def delete(self, request, pk, endorsement_id):
        failure = change(
            remove_tag,
            owner=membership_for(request.user),
            record_id=pk,
            endorsement_id=endorsement_id,
        )
        return failure or Response(status=204)


class ClaimEndorsementsView(APIView):
    @extend_schema(responses=ClaimEndorsementSerializer(many=True))
    def get(self, request, pk):
        try:
            manager = role_membership(request.user, CompanyMembership.Role.MANAGER, "manager")
        except DjangoValidationError as error:
            return Response({"detail": error.messages[0]}, status=403)
        try:
            endorsements = manager_summary(manager=manager, record_id=pk)
        except ObjectDoesNotExist as error:
            raise Http404 from error
        return Response(ClaimEndorsementSerializer(endorsements, many=True).data)


class EndorsementRequestsView(APIView):
    @extend_schema(
        parameters=[
            OpenApiParameter(
                name="page",
                type={"type": "integer", "minimum": 1},
                location=OpenApiParameter.QUERY,
            )
        ],
        responses=EndorsementRequestPageSerializer,
    )
    def get(self, request):
        member = membership_for(request.user)
        try:
            page = positive_page_number(request.query_params.get("page"))
        except DjangoValidationError as error:
            return Response({"detail": error.messages[0]}, status=400)
        start = (page - 1) * PAGE_SIZE
        unanswered_first = Case(
            When(state=Endorsement.State.REQUESTED, is_closed=False, then=Value(0)),
            default=Value(1),
        )
        requests = list(
            visible_requests(member).order_by(unanswered_first, "-record__work_date", "-pk")[
                start : start + PAGE_SIZE + 1
            ]
        )
        return Response(
            EndorsementRequestPageSerializer(
                {
                    "results": requests[:PAGE_SIZE],
                    "next_page": page + 1 if len(requests) > PAGE_SIZE else None,
                }
            ).data
        )


class EndorsementCountView(APIView):
    @extend_schema(responses=EndorsementCountSerializer)
    def get(self, request):
        return Response({"count": unanswered_requests(membership_for(request.user)).count()})


class EndorsementAnswerView(APIView):
    state = None

    @extend_schema(request=None, responses={204: None, 400: ErrorDetailSerializer})
    def post(self, request, pk):
        failure = change(
            answer_request,
            colleague=membership_for(request.user),
            endorsement_id=pk,
            state=self.state,
        )
        return failure or Response(status=204)
