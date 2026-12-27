from datetime import UTC, datetime
from pathlib import Path

from .test import *  # noqa: F403

E2E_FRONTEND_URL = f"http://127.0.0.1:{env('E2E_FRONTEND_PORT', default='3100')}"  # noqa: F405
# Keep artifacts in the path bootstrap and Playwright teardown can safely remove.
E2E_ARTIFACT_DIR = Path(BASE_DIR / ".e2e")  # noqa: F405
DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": E2E_ARTIFACT_DIR / "db.sqlite3",
    }
}
STORAGES["private"]["OPTIONS"]["location"] = str(E2E_ARTIFACT_DIR / "private-media")  # noqa: F405
EMAIL_BACKEND = "django.core.mail.backends.filebased.EmailBackend"
EMAIL_FILE_PATH = E2E_ARTIFACT_DIR / "mail"
ALLOWED_HOSTS = ["127.0.0.1", "localhost"]
CORS_ALLOWED_ORIGINS = [E2E_FRONTEND_URL]
CSRF_TRUSTED_ORIGINS = [E2E_FRONTEND_URL]
WIO_APP_URL = E2E_FRONTEND_URL
WIO_FIXED_NOW = datetime(2026, 7, 29, 12, tzinfo=UTC)
