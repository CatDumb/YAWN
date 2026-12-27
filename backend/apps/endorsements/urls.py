from django.urls import path

from apps.endorsements.models import Endorsement
from apps.endorsements.views import (
    ClaimEndorsementsView,
    ColleagueSearchView,
    EndorsementAnswerView,
    EndorsementCountView,
    EndorsementRequestsView,
    RecordEndorsementsView,
    RecordEndorsementView,
)

urlpatterns = [
    path(
        "work-in-office/<int:pk>/endorsements/",
        RecordEndorsementsView.as_view(),
        name="record-endorsements",
    ),
    path(
        "work-in-office/<int:pk>/endorsements/<int:endorsement_id>/",
        RecordEndorsementView.as_view(),
        name="record-endorsement",
    ),
    path("endorsements/", EndorsementRequestsView.as_view(), name="endorsement-requests"),
    path("endorsements/count/", EndorsementCountView.as_view(), name="endorsement-count"),
    path("endorsements/colleagues/", ColleagueSearchView.as_view(), name="colleague-search"),
    path(
        "endorsements/claims/<int:pk>/",
        ClaimEndorsementsView.as_view(),
        name="claim-endorsements",
    ),
    path(
        "endorsements/<int:pk>/endorse/",
        EndorsementAnswerView.as_view(state=Endorsement.State.ENDORSED),
        name="endorsement-endorse",
    ),
    path(
        "endorsements/<int:pk>/withdraw/",
        EndorsementAnswerView.as_view(state=Endorsement.State.WITHDRAWN),
        name="endorsement-withdraw",
    ),
]
