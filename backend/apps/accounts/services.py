import logging
import math

from django.conf import settings
from django.core.mail import send_mail
from django.db import transaction

from apps.accounts.models import UserPreference

logger = logging.getLogger("wio.auth")


OTP_EMAIL = {
    UserPreference.Language.ENGLISH: (
        "Your YAWN sign-in code",
        "Your YAWN sign-in code is {code}. It expires in {minutes} minutes.",
    ),
    UserPreference.Language.VIETNAMESE: (
        "Mã đăng nhập YAWN của bạn",
        "Mã đăng nhập YAWN của bạn là {code}. Mã hết hạn sau {minutes} phút.",
    ),
}
APPROVAL_EMAIL = {
    UserPreference.Language.ENGLISH: (
        "Your YAWN access has been approved",
        "Your YAWN access request has been approved.\n\n"
        "Open {url} and choose Already approved? Sign in to request your sign-in code.",
    ),
    UserPreference.Language.VIETNAMESE: (
        "Yêu cầu truy cập YAWN của bạn đã được duyệt",
        "Yêu cầu truy cập YAWN của bạn đã được duyệt.\n\n"
        "Mở {url} và chọn Đã được duyệt? Đăng nhập để yêu cầu mã đăng nhập.",
    ),
}


def saved_language(recipient: str) -> str | None:
    return (
        UserPreference.objects.filter(user__email__iexact=recipient)
        # Signing in creates this untouched default row; it is not a choice of English.
        .exclude(version=1, language=UserPreference.Language.ENGLISH)
        .values_list("language", flat=True)
        .first()
    )


def localized_email(copy, language):
    """Return (subject, body): the saved language, or every language when none is saved."""
    versions = [copy[language]] if language in copy else copy.values()
    return tuple(
        separator.join(parts)
        for separator, parts in zip(
            (" / ", "\n\n---\n\n"), zip(*versions, strict=True), strict=True
        )
    )


def send_otp_email(*, recipient: str, code: str, language: str | None = None) -> None:
    """Send one OTP email without exposing delivery details in logs."""
    expiry_minutes = max(1, math.ceil(settings.WIO_OTP_TTL_SECONDS / 60))
    subject, message = localized_email(OTP_EMAIL, language)
    try:
        sent = send_mail(
            subject=subject,
            message=message.format(code=code, minutes=expiry_minutes),
            from_email=settings.DEFAULT_FROM_EMAIL,
            recipient_list=[recipient],
            fail_silently=False,
        )
    except Exception:  # Email backends raise provider-specific exceptions.
        logger.error("otp_email_delivery_failed")
        return

    if sent != 1:
        logger.error("otp_email_delivery_failed")


def schedule_otp_email_delivery(*, recipient: str, code: str) -> None:
    """Schedule OTP delivery only after its challenge transaction commits."""
    language = saved_language(recipient)
    transaction.on_commit(lambda: send_otp_email(recipient=recipient, code=code, language=language))


def send_approval_email(*, recipient: str, language: str | None = None) -> None:
    """Send a post-approval notification without leaking delivery details to logs."""
    # TODO: Add branded HTML approval email in a future release.
    subject, message = localized_email(APPROVAL_EMAIL, language)
    try:
        sent = send_mail(
            subject=subject,
            message=message.format(url=settings.WIO_APP_URL),
            from_email=settings.DEFAULT_FROM_EMAIL,
            recipient_list=[recipient],
            fail_silently=False,
        )
    except Exception:  # Email backends raise provider-specific exceptions.
        logger.error("approval_email_delivery_failed")
        return

    if sent != 1:
        logger.error("approval_email_delivery_failed")


def schedule_approval_email_delivery(*, recipient: str) -> None:
    """Schedule approval notification only after the approval transaction commits."""
    language = saved_language(recipient)
    transaction.on_commit(lambda: send_approval_email(recipient=recipient, language=language))
