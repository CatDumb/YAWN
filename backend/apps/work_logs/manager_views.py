from django.core.exceptions import ValidationError as DjangoValidationError
from django.db.models import Exists, OuterRef, Q
from django.shortcuts import get_object_or_404
from drf_spectacular.utils import extend_schema
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import CompanyMembership, ManagerAssignment
from apps.work_logs.approvals import (
    DECISION_EVENTS,
    approve_batch,
    decision_events,
    role_membership,
)
from apps.work_logs.assignments import assign_manager, cancel_assignment, end_assignment
from apps.work_logs.models import WorkInOfficeRecord
from apps.work_logs.serializers import (
    ApprovalBatchRequestSerializer,
    ApprovalBatchResponseSerializer,
    DecisionHistoryFilterSerializer,
    DecisionHistoryPageSerializer,
    ErrorDetailSerializer,
    ManagerAssignmentCreateSerializer,
    ManagerAssignmentEndSerializer,
    ManagerAssignmentPageSerializer,
    ManagerAssignmentSerializer,
)
from apps.work_logs.services import company_today
from apps.work_logs.views import (
    APPROVAL_PAGE_PARAMETER,
    positive_page_number,
    safe_failure_response,
)

PAGE_SIZE = 50


def _role_or_403(request, role, label):
    try:
        return role_membership(request.user, role, label)
    except DjangoValidationError as error:
        raise PermissionDenied(error.messages[0]) from error


def _manager(request):
    return _role_or_403(request, CompanyMembership.Role.MANAGER, "manager")


def _hr(request):
    return _role_or_403(request, CompanyMembership.Role.HR_ADMIN, "HR/admin")


def _display_name(membership):
    return membership.user.get_full_name() or membership.user.email


class ApprovalBatchView(APIView):
    """Approve up to 50 claims. Each one succeeds or fails alone."""

    @extend_schema(
        request=ApprovalBatchRequestSerializer, responses=ApprovalBatchResponseSerializer
    )
    def post(self, request):
        manager = _manager(request)
        serializer = ApprovalBatchRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(
            {"results": approve_batch(manager=manager, items=serializer.validated_data["items"])}
        )


class DecisionHistoryView(APIView):
    """Decisions the signed-in manager made, from the audit trail."""

    @extend_schema(
        parameters=[APPROVAL_PAGE_PARAMETER, DecisionHistoryFilterSerializer],
        responses=DecisionHistoryPageSerializer,
    )
    def get(self, request):
        manager = _manager(request)
        filters = DecisionHistoryFilterSerializer(data=request.query_params)
        filters.is_valid(raise_exception=True)
        try:
            page = positive_page_number(request.query_params.get("page"))
        except DjangoValidationError as error:
            return Response({"detail": error.messages[0]}, status=400)
        start = (page - 1) * PAGE_SIZE
        events = list(
            decision_events(manager, **filters.validated_data)[start : start + PAGE_SIZE + 1]
        )
        has_next = len(events) > PAGE_SIZE
        events = events[:PAGE_SIZE]
        records = WorkInOfficeRecord.objects.select_related("employee__user").in_bulk(
            [int(event.target_id) for event in events]
        )
        outcomes = {event_type: outcome for outcome, event_type in DECISION_EVENTS.items()}
        results = []
        for event in events:
            record = records[int(event.target_id)]
            results.append(
                {
                    "id": event.pk,
                    "record_id": (
                        record.pk
                        if record.approval_owner_snapshot.get("membership_id") == manager.pk
                        else None
                    ),
                    "employee_name": _display_name(record.employee),
                    "employee_email": record.employee.user.email,
                    "work_date": record.work_date,
                    "outcome": outcomes[event.event_type],
                    "reason": event.metadata.get("reason", ""),
                    "decided_at": event.created_at,
                    "ended_by": event.ended_by,
                }
            )
        return Response(
            DecisionHistoryPageSerializer(
                {"results": results, "next_page": page + 1 if has_next else None}
            ).data
        )


def _assignment_data(assignment):
    manager = assignment.manager
    return {
        "id": assignment.pk,
        "manager_membership_id": manager.pk,
        "manager_name": _display_name(manager),
        "manager_available": (
            manager.is_active
            and manager.user.is_active
            and manager.role == CompanyMembership.Role.MANAGER
        ),
        "effective_from": assignment.effective_from,
        "effective_to": assignment.effective_to,
    }


def _assignment_response(change, *, status, event_type):
    """Run one change and map its result or failure to a response."""
    try:
        assignment = change()
    except RuntimeError:
        return Response(
            {"detail": "Assignment changed. Reload latest state and retry."}, status=409
        )
    except DjangoValidationError as error:
        return Response({"detail": error.messages[0]}, status=400)
    except Exception as error:
        return safe_failure_response(
            "Manager assignment is temporarily unavailable. Try again later.",
            event_type=event_type,
            error=error,
        )
    return Response(assignment and _assignment_data(assignment), status=status)


def _scoped_assignment(hr, pk):
    return get_object_or_404(ManagerAssignment, pk=pk, employee__company=hr.company, is_active=True)


class ManagerAssignmentsView(APIView):
    @extend_schema(parameters=[APPROVAL_PAGE_PARAMETER], responses=ManagerAssignmentPageSerializer)
    def get(self, request):
        hr = _hr(request)
        try:
            page = positive_page_number(request.query_params.get("page"))
        except DjangoValidationError as error:
            return Response({"detail": error.messages[0]}, status=400)
        today = company_today(hr.company)
        open_assignments = ManagerAssignment.objects.filter(is_active=True).filter(
            Q(effective_to__isnull=True) | Q(effective_to__gte=today)
        )
        usable = open_assignments.filter(
            employee=OuterRef("pk"),
            effective_from__lte=today,
            manager__role=CompanyMembership.Role.MANAGER,
            manager__is_active=True,
            manager__user__is_active=True,
        )
        employees = CompanyMembership.objects.filter(
            company=hr.company, is_active=True, user__is_active=True
        ).annotate(has_manager=Exists(usable))
        start = (page - 1) * PAGE_SIZE
        members = list(
            employees.select_related("user").order_by(
                "has_manager", "user__first_name", "user__last_name", "user__email", "pk"
            )[start : start + PAGE_SIZE + 1]
        )
        assignments = {}
        for assignment in (
            open_assignments.filter(employee__in=[member.pk for member in members])
            .select_related("manager__user")
            .order_by("effective_from", "pk")
        ):
            assignments.setdefault(assignment.employee_id, []).append(assignment)
        results = []
        for member in members[:PAGE_SIZE]:
            rows = assignments.get(member.pk, [])
            results.append(
                {
                    "employee_membership_id": member.pk,
                    "name": _display_name(member),
                    "email": member.user.email,
                    "has_manager": member.has_manager,
                    "current": next(
                        (_assignment_data(row) for row in rows if row.effective_from <= today),
                        None,
                    ),
                    "upcoming": [
                        _assignment_data(row) for row in rows if row.effective_from > today
                    ],
                }
            )
        return Response(
            ManagerAssignmentPageSerializer(
                {
                    "company_date": today,
                    "without_manager_count": employees.filter(has_manager=False).count(),
                    "results": results,
                    "next_page": page + 1 if len(members) > PAGE_SIZE else None,
                }
            ).data
        )

    @extend_schema(
        request=ManagerAssignmentCreateSerializer,
        responses={201: ManagerAssignmentSerializer, 409: ErrorDetailSerializer},
    )
    def post(self, request):
        hr = _hr(request)
        serializer = ManagerAssignmentCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        employee = get_object_or_404(
            CompanyMembership,
            pk=data["employee_membership_id"],
            company=hr.company,
            is_active=True,
        )
        return _assignment_response(
            lambda: assign_manager(
                hr=hr,
                employee_id=employee.pk,
                manager_id=data["manager_membership_id"],
                effective_from=data["effective_from"],
                replaces=data["replaces"],
            ),
            status=201,
            event_type="manager_assignment_create_failed",
        )


class ManagerAssignmentDetailView(APIView):
    @extend_schema(responses={204: None, 409: ErrorDetailSerializer})
    def delete(self, request, pk):
        hr = _hr(request)
        assignment = _scoped_assignment(hr, pk)
        return _assignment_response(
            lambda: cancel_assignment(hr=hr, assignment=assignment),
            status=204,
            event_type="manager_assignment_cancel_failed",
        )


class ManagerAssignmentEndView(APIView):
    @extend_schema(
        request=ManagerAssignmentEndSerializer,
        responses={200: ManagerAssignmentSerializer, 409: ErrorDetailSerializer},
    )
    def post(self, request, pk):
        hr = _hr(request)
        assignment = _scoped_assignment(hr, pk)
        serializer = ManagerAssignmentEndSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return _assignment_response(
            lambda: end_assignment(hr=hr, assignment=assignment, **serializer.validated_data),
            status=200,
            event_type="manager_assignment_end_failed",
        )
