from django.urls import include, path
from drf_spectacular.views import (
    SpectacularAPIView,
    SpectacularRedocView,
    SpectacularSwaggerView,
)

urlpatterns = [
    path("schema/", SpectacularAPIView.as_view(), name="schema"),
    path(
        "schema/swagger-ui/",
        SpectacularSwaggerView.as_view(url_name="schema"),
        name="swagger-ui",
    ),
    path("schema/redoc/", SpectacularRedocView.as_view(url_name="schema"), name="redoc"),
    path("v1/", include("apps.accounts.urls")),
    path("v1/", include("apps.work_logs.urls")),
    path("v1/", include("apps.seating.urls")),
    path("v1/", include("apps.endorsements.urls")),
    path("v1/", include("apps.evidence.urls")),
]
