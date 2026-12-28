import re
from pathlib import Path

import environ
import sentry_sdk
from django.core.exceptions import ImproperlyConfigured
from sentry_sdk.integrations.django import DjangoIntegration

BASE_DIR = Path(__file__).resolve().parents[2]

env = environ.Env(
    DJANGO_DEBUG=(bool, False),
    DJANGO_READ_DOT_ENV_FILE=(bool, False),
    SENTRY_TRACES_SAMPLE_RATE=(float, 0.0),
)

if env.bool("DJANGO_READ_DOT_ENV_FILE", default=False):
    environ.Env.read_env(BASE_DIR / ".env")

SECRET_KEY = env(
    "DJANGO_SECRET_KEY",
    default="django-insecure-local-development-only",
)
DEBUG = env.bool("DJANGO_DEBUG", default=False)
ALLOWED_HOSTS = env.list(
    "DJANGO_ALLOWED_HOSTS",
    default=["localhost", "127.0.0.1"],
)

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "corsheaders",
    "rest_framework",
    "drf_spectacular",
    "apps.accounts",
    "apps.work_logs",
    "apps.audit",
    "apps.seating",
    "apps.endorsements",
    "apps.evidence",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "config.middleware.RequestLogMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "config.wsgi.application"

DATABASES = {
    "default": env.db(
        "DATABASE_URL",
        default="postgresql://wio:wio@localhost:5432/wio",
    )
}

AUTH_USER_MODEL = "accounts.User"
AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

LANGUAGE_CODE = "en-us"
TIME_ZONE = env("WIO_COMPANY_TIME_ZONE", default="Asia/Ho_Chi_Minh")
USE_I18N = True
USE_TZ = True

STATIC_URL = "static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage"},
}
# Evidence and floor plans. Never add a URL route here: views check access and stream files.
WIO_R2_BUCKET = env("WIO_R2_BUCKET", default="")
WIO_R2_ACCOUNT_ID = env("WIO_R2_ACCOUNT_ID", default="")
WIO_R2_ACCESS_KEY_ID = env("WIO_R2_ACCESS_KEY_ID", default="")
WIO_R2_SECRET_ACCESS_KEY = env("WIO_R2_SECRET_ACCESS_KEY", default="")
if WIO_R2_BUCKET:
    # Cloudflare R2 speaks the S3 protocol, so the S3 storage class is the right one.
    STORAGES["private"] = {
        "BACKEND": "storages.backends.s3.S3Storage",
        "OPTIONS": {
            "bucket_name": WIO_R2_BUCKET,
            # Override only for a bucket with a jurisdiction (such as eu) or the local R2 server.
            "endpoint_url": env("WIO_R2_ENDPOINT_URL", default="")
            or f"https://{WIO_R2_ACCOUNT_ID}.r2.cloudflarestorage.com",
            "region_name": "auto",
            "addressing_style": "path",
            "signature_version": "s3v4",
            "access_key": WIO_R2_ACCESS_KEY_ID,
            "secret_key": WIO_R2_SECRET_ACCESS_KEY,
            "default_acl": None,
            "querystring_auth": True,
            "file_overwrite": False,
        },
    }
else:
    STORAGES["private"] = {
        "BACKEND": "django.core.files.storage.FileSystemStorage",
        "OPTIONS": {
            "location": env("WIO_PRIVATE_MEDIA_ROOT", default=str(BASE_DIR / "private-media")),
            "base_url": None,
        },
    }
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [
        "rest_framework.authentication.SessionAuthentication",
    ],
    "DEFAULT_PERMISSION_CLASSES": [
        "rest_framework.permissions.IsAuthenticated",
        "apps.accounts.permissions.HasActiveCompanyMembership",
    ],
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
}

SPECTACULAR_SETTINGS = {
    "TITLE": "YAWN API",
    "DESCRIPTION": "API for work-in-office tracking and approval workflows.",
    "VERSION": "1.0.0",
    "SERVE_INCLUDE_SCHEMA": False,
    "SERVE_PERMISSIONS": ["rest_framework.permissions.IsAdminUser"],
}

CORS_ALLOWED_ORIGINS = env.list("DJANGO_CORS_ALLOWED_ORIGINS", default=[])
CORS_ALLOW_CREDENTIALS = True
CORS_EXPOSE_HEADERS = ["X-Has-Next"]
CSRF_TRUSTED_ORIGINS = env.list("DJANGO_CSRF_TRUSTED_ORIGINS", default=[])
SESSION_COOKIE_SAMESITE = env("DJANGO_SESSION_COOKIE_SAMESITE", default="Lax")
CSRF_COOKIE_SAMESITE = env("DJANGO_CSRF_COOKIE_SAMESITE", default="Lax")

EMAIL_BACKEND = env(
    "DJANGO_EMAIL_BACKEND",
    default="django.core.mail.backends.smtp.EmailBackend",
)
EMAIL_HOST = env("DJANGO_EMAIL_HOST", default="localhost")
EMAIL_PORT = env.int("DJANGO_EMAIL_PORT", default=25)
EMAIL_HOST_USER = env("DJANGO_EMAIL_HOST_USER", default="")
EMAIL_HOST_PASSWORD = env("DJANGO_EMAIL_HOST_PASSWORD", default="")
EMAIL_USE_TLS = env.bool("DJANGO_EMAIL_USE_TLS", default=False)
DEFAULT_FROM_EMAIL = env("DJANGO_DEFAULT_FROM_EMAIL", default="no-reply@example.com")
DJANGO_EMAIL_TIMEOUT_SECONDS = env.int("DJANGO_EMAIL_TIMEOUT_SECONDS", default=10)
if DJANGO_EMAIL_TIMEOUT_SECONDS < 1:
    raise ImproperlyConfigured("DJANGO_EMAIL_TIMEOUT_SECONDS must be a positive integer.")
EMAIL_TIMEOUT = DJANGO_EMAIL_TIMEOUT_SECONDS

WIO_OTP_TTL_SECONDS = env.int("WIO_OTP_TTL_SECONDS", default=600)
WIO_OTP_MAX_ATTEMPTS = env.int("WIO_OTP_MAX_ATTEMPTS", default=5)
WIO_OTP_RESEND_SECONDS = env.int("WIO_OTP_RESEND_SECONDS", default=60)
WIO_OTP_REQUESTS_PER_HOUR = env.int("WIO_OTP_REQUESTS_PER_HOUR", default=5)
WIO_OTP_IP_REQUESTS_PER_HOUR = env.int("WIO_OTP_IP_REQUESTS_PER_HOUR", default=100)
WIO_APP_URL = env("WIO_APP_URL", default="http://localhost:3000")
WIO_SIGNUP_COMPANY_SLUG = env("WIO_SIGNUP_COMPANY_SLUG", default="")
WIO_SIGNUP_REQUESTS_PER_HOUR = env.int("WIO_SIGNUP_REQUESTS_PER_HOUR", default=5)
WIO_SIGNUP_FINGERPRINT_REQUESTS_PER_HOUR = env.int(
    "WIO_SIGNUP_FINGERPRINT_REQUESTS_PER_HOUR",
    default=20,
)
WIO_ALLOW_INSECURE_DEV_SEED = env.bool("WIO_ALLOW_INSECURE_DEV_SEED", default=False)
WIO_TRUST_PROXY_HEADERS = env.bool("WIO_TRUST_PROXY_HEADERS", default=False)
WIO_ENFORCE_SINGLE_COMPANY = env.bool("WIO_ENFORCE_SINGLE_COMPANY", default=False)

# Sessions last a fixed 14 days. Activity does not extend this window.
SESSION_COOKIE_AGE = 14 * 24 * 60 * 60
SESSION_SAVE_EVERY_REQUEST = False

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "filters": {
        "request_id": {"()": "config.logging.RequestIdFilter"},
    },
    "formatters": {
        "json": {
            "()": "pythonjsonlogger.json.JsonFormatter",
            "format": (
                "%(asctime)s %(levelname)s %(name)s %(message)s "
                "%(request_id)s %(deployment_version)s"
            ),
        },
    },
    "handlers": {
        "console": {
            "class": "logging.StreamHandler",
            "filters": ["request_id"],
            "formatter": "json",
        },
    },
    "root": {"handlers": ["console"], "level": env("DJANGO_LOG_LEVEL", default="INFO")},
}


def without_file_keys(value):
    """Mask private file names. S3 calls put them in breadcrumbs, spans and error messages."""
    if isinstance(value, str):
        return re.sub(r"[0-9a-f]{32}\.jpg", "[file]", value)
    if isinstance(value, dict):
        return {key: without_file_keys(item) for key, item in value.items()}
    if isinstance(value, list | tuple):
        return [without_file_keys(item) for item in value]
    return value


def drop_query_string(event, _hint):
    """Query strings can carry the employee name a manager searched for."""
    event.get("request", {}).pop("query_string", None)
    return without_file_keys(event)


SENTRY_DSN = env("SENTRY_DSN", default="")
if SENTRY_DSN:
    sentry_sdk.init(
        dsn=SENTRY_DSN,
        integrations=[DjangoIntegration()],
        send_default_pii=False,
        # Bodies and frame variables can carry OTP codes and notes.
        max_request_body_size="never",
        include_local_variables=False,
        before_send=drop_query_string,
        before_send_transaction=drop_query_string,
        traces_sample_rate=env.float("SENTRY_TRACES_SAMPLE_RATE", default=0.0),
        environment=env("SENTRY_ENVIRONMENT", default="development"),
        release=env("DEPLOYMENT_VERSION", default=None),
    )
