import contextvars
import logging
import os

request_id_context: contextvars.ContextVar[str] = contextvars.ContextVar(
    "request_id",
    default="-",
)


class RequestIdFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        record.request_id = request_id_context.get()
        # Django attaches the request to 4xx and 5xx records, and its text has the query string.
        record.__dict__.pop("request", None)
        record.deployment_version = os.getenv("DEPLOYMENT_VERSION", "development")
        return True
