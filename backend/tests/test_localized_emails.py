from datetime import date

import pytest
from django.core import mail
from django.test import override_settings

from apps.accounts.models import Company, CompanyMembership, User, UserPreference
from apps.accounts.services import schedule_approval_email_delivery, schedule_otp_email_delivery
from apps.work_logs.approvals import send_rejection_email
from apps.work_logs.models import WorkInOfficeRecord


def person(language=None):
    user = User.objects.create_user(email="Employee@example.com")
    if language:
        UserPreference.objects.create(user=user, language=language, version=2)
    return user


@pytest.mark.django_db(transaction=True)
def test_untouched_default_preference_is_not_a_choice_of_english():
    user = person()
    UserPreference.objects.create(user=user)

    schedule_otp_email_delivery(recipient=user.email, code="123456")

    assert "sign-in code is 123456" in mail.outbox[0].body
    assert "Mã đăng nhập YAWN của bạn là 123456" in mail.outbox[0].body


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize(
    ("language", "present", "absent"),
    [
        ("en", ["Your YAWN sign-in code is 123456."], ["Mã đăng nhập"]),
        ("vi", ["Mã đăng nhập YAWN của bạn là 123456."], ["sign-in code"]),
        (None, ["Your YAWN sign-in code is 123456.", "Mã đăng nhập YAWN của bạn là 123456."], []),
    ],
)
def test_otp_email_uses_saved_language_or_both(language, present, absent):
    schedule_otp_email_delivery(recipient=person(language).email, code="123456")

    content = f"{mail.outbox[0].subject}\n{mail.outbox[0].body}"
    assert all(text in content for text in present)
    assert not any(text in content for text in absent)


@pytest.mark.django_db(transaction=True)
@override_settings(WIO_APP_URL="https://app.example.test")
def test_approval_email_is_bilingual_until_a_preference_exists():
    user = person()
    schedule_approval_email_delivery(recipient=user.email)
    UserPreference.objects.create(user=user, language="vi")
    schedule_approval_email_delivery(recipient=user.email)

    assert "Already approved? Sign in" in mail.outbox[0].body
    assert "Đã được duyệt? Đăng nhập" in mail.outbox[0].body
    assert "https://app.example.test" in mail.outbox[1].body
    assert mail.outbox[1].subject == "Yêu cầu truy cập YAWN của bạn đã được duyệt"
    assert "approved" not in mail.outbox[1].body


@pytest.mark.parametrize(
    ("language", "dates"),
    [
        ("en", ["July 4, 2026"]),
        ("vi", ["04/07/2026"]),
        (None, ["July 4, 2026", "04/07/2026"]),
    ],
)
def test_rejection_email_writes_the_date_for_the_reader(db, language, dates):
    company = Company.objects.create(name="Yawn", slug="yawn")
    employee = CompanyMembership.objects.create(user=person(language), company=company)
    record = WorkInOfficeRecord(pk=7, employee=employee, work_date=date(2026, 7, 4))

    send_rejection_email(record)

    body = mail.outbox[0].body
    assert all(text in body for text in dates)
    assert "2026-07-04" not in body
