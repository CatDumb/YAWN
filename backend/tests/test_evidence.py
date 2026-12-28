import logging
from datetime import timedelta
from io import BytesIO
from pathlib import Path

import pytest
from django.core.exceptions import ValidationError
from django.core.files.base import ContentFile
from django.core.files.storage import storages
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import CommandError, call_command
from django.db import DatabaseError
from django.test import Client
from django.urls import reverse
from django.utils import timezone
from PIL import Image

from apps.accounts.models import Company, CompanyMembership, ManagerAssignment, User
from apps.audit.models import AuditEvent
from apps.endorsements.services import answer_request, tag_colleagues
from apps.evidence import services
from apps.evidence.models import EvidenceHold, EvidenceImage
from apps.work_logs import approvals
from apps.work_logs.models import FiscalPeriod, WorkInOfficeRecord
from apps.work_logs.services import reverse_approved_record, save_record
from config.settings.base import drop_query_string

DAY = timedelta(days=1)
State = WorkInOfficeRecord.ReviewState


def photo(name="my-secret-name.png", size=(60, 40), **options):
    buffer = BytesIO()
    Image.new("RGB", size, "red").save(buffer, format="PNG", **options)
    return SimpleUploadedFile(name, buffer.getvalue(), content_type="image/png")


class World:
    def __init__(self):
        self.company = Company.objects.create(name="Yawn", slug="yawn")
        self.employee = self.member("employee")
        self.manager = self.member("manager", role="manager")
        self.hr = self.member("hr", role="hr_admin")
        self.assignment = ManagerAssignment.objects.create(
            manager=self.manager, employee=self.employee, effective_from=self.today
        )

    @property
    def today(self):
        return timezone.localdate()

    def member(self, name, role="employee", company=None):
        user = User.objects.create_user(email=f"{name}@example.com", is_staff=role == "hr_admin")
        return CompanyMembership.objects.create(
            user=user, company=company or self.company, role=role
        )

    def client(self, member):
        client = Client()
        client.force_login(member.user)
        return client

    def draft(self, **values):
        return save_record(
            employee=self.employee,
            work_date=self.today,
            location_choice="in_office",
            save_as_draft=True,
            **values,
        )

    def submit(self, record, location="in_office"):
        record.refresh_from_db()
        return save_record(
            employee=self.employee,
            work_date=record.work_date,
            location_choice=location,
            version=record.version,
            expected_record_id=record.pk,
        )

    def add(self, record, upload=None):
        return services.add_image(
            owner=self.employee,
            actor=self.employee.user,
            record_id=record.pk,
            upload=upload or photo(),
        )

    def approve(self, record):
        return approvals.approve_record(
            manager=self.manager, record_id=record.pk, version=record.version
        )

    def reject(self, record):
        return approvals.reject_scoped_record(
            manager=self.manager, record_id=record.pk, version=record.version, reason="No badge"
        )


@pytest.fixture
def world(db):
    return World()


def files():
    root = Path(storages["private"].location)
    return [path for path in root.rglob("*") if path.is_file()]


def deadline(image):
    return EvidenceImage.objects.with_purge_after().get(pk=image.pk).purge_after


def upload_url(record):
    return f"/api/v1/work-in-office/{record.pk}/evidence/"


def image_url(image):
    return f"/api/v1/evidence/{image.pk}/image/"


def move_clock(settings, delta):
    settings.WIO_FIXED_NOW = timezone.now() + delta


# Upload


def test_upload_stores_only_a_sanitized_copy_under_a_random_key(world):
    record = world.draft()
    exif = Image.Exif()
    exif[0x010E] = "secret-gps"
    response = world.client(world.employee).post(
        upload_url(record), {"image": photo(exif=exif.tobytes())}
    )

    assert response.status_code == 201
    body = response.json()
    assert body["can_edit"] is True and body["held"] is False
    assert set(body["results"][0]) == {"id", "created_at", "purge_after"}
    (stored,) = files()
    image = EvidenceImage.objects.get()
    assert image.storage_key.endswith(stored.name)
    content = stored.read_bytes()
    assert content.startswith(b"\xff\xd8") and b"secret" not in content
    assert (image.byte_size, image.width, image.height) == (len(content), 60, 40)
    event = AuditEvent.objects.get(event_type="evidence.image_added")
    assert event.metadata == {"record_id": record.pk}
    record.refresh_from_db()
    assert (record.version, record.review_state) == (1, State.DRAFT)
    timeline = world.client(world.employee).get(f"/api/v1/work-in-office/{record.pk}/timeline/")
    assert "evidence" not in timeline.content.decode()


def test_oversized_body_is_refused_before_the_body_is_read(world, monkeypatch):
    record = world.draft()
    client = Client(enforce_csrf_checks=True)
    client.force_login(world.employee.user)

    def fail(self):
        raise AssertionError("body was parsed")

    monkeypatch.setattr("django.core.handlers.wsgi.WSGIRequest._load_post_and_files", fail)
    response = client.post(upload_url(record), {"image": SimpleUploadedFile("a", b"x" * 6_000_000)})

    assert response.status_code == 413
    assert response.json()["code"] == "too_large"
    assert not EvidenceImage.objects.exists()


def test_a_file_just_over_the_limit_is_refused(world):
    record = world.draft()
    upload = SimpleUploadedFile("a.png", b"x" * (services.MAX_UPLOAD_BYTES + 1))
    response = world.client(world.employee).post(upload_url(record), {"image": upload})
    assert (response.status_code, response.json()["code"]) == (413, "too_large")


@pytest.mark.parametrize("content", [b"", b"<svg onload=alert(1)>"])
def test_invalid_image_leaves_no_file_and_frees_its_slot(world, content):
    record = world.draft()
    client = world.client(world.employee)
    response = client.post(upload_url(record), {"image": SimpleUploadedFile("a.png", content)})
    assert (response.status_code, response.json()["code"]) == (400, "invalid_image")
    assert files() == []
    assert client.post(upload_url(record), {}).status_code == 400
    for _ in range(3):
        assert client.post(upload_url(record), {"image": photo()}).status_code == 201


def test_a_fourth_image_is_refused_until_one_is_removed(world, django_capture_on_commit_callbacks):
    record = world.draft()
    client = world.client(world.employee)
    images = [world.add(record) for _ in range(3)]
    response = client.post(upload_url(record), {"image": photo()})
    assert (response.status_code, response.json()["code"]) == (400, "image_limit")

    with django_capture_on_commit_callbacks(execute=True):
        assert client.delete(f"{upload_url(record)}{images[0].pk}/").status_code == 204
    assert len(files()) == 2
    images[0].refresh_from_db()
    assert images[0].deleted_at and images[0].delete_requested_at
    assert client.get(image_url(images[0])).status_code == 404
    events = AuditEvent.objects.filter(
        target_type="evidence.EvidenceImage", target_id=str(images[0].pk)
    ).order_by("pk")
    assert [event.event_type for event in events] == [
        "evidence.image_added",
        "evidence.image_removed",
        "evidence.image_deleted",
    ]
    assert client.post(upload_url(record), {"image": photo()}).status_code == 201


def test_hourly_limit_counts_removed_and_failed_uploads(world, settings, monkeypatch):
    monkeypatch.setattr(services, "MAX_UPLOADS_PER_HOUR", 3)
    record = world.draft()
    with pytest.raises(ValidationError):
        world.add(record, SimpleUploadedFile("a.png", b"nope"))
    for _ in range(2):
        image = world.add(record)
        services.remove_image(
            owner=world.employee,
            actor=world.employee.user,
            record_id=record.pk,
            image_id=image.pk,
        )
    response = world.client(world.employee).post(upload_url(record), {"image": photo()})
    assert (response.status_code, response.json()["code"]) == (429, "rate_limited")

    move_clock(settings, timedelta(hours=1, seconds=1))
    world.add(record)


@pytest.mark.parametrize("state", ["pending", "approved", "not_required"])
def test_evidence_cannot_change_after_submission(world, state):
    record = world.draft()
    image = world.add(record)
    record = world.submit(record, "not_in_office" if state == "not_required" else "in_office")
    if state == "approved":
        record = world.approve(record)
    client = world.client(world.employee)
    assert client.get(upload_url(record)).json()["can_edit"] is False
    assert client.post(upload_url(record), {"image": photo()}).json()["code"] == "locked"
    assert client.delete(f"{upload_url(record)}{image.pk}/").json()["code"] == "locked"
    assert len(files()) == 1


def test_only_the_owner_can_add_or_remove(world):
    record = world.draft()
    image = world.add(record)
    world.reject(world.submit(record))
    for member in (world.manager, world.hr, world.member("colleague")):
        client = world.client(member)
        assert client.post(upload_url(record), {"image": photo()}).status_code == 404
        assert client.delete(f"{upload_url(record)}{image.pk}/").status_code == 404
    assert len(files()) == 1


# Failure safety


def test_database_failure_after_the_file_write_leaves_no_file(world, monkeypatch):
    record = world.draft()
    written = []

    def fail(**kwargs):
        written.extend(files())
        raise DatabaseError("lost connection")

    monkeypatch.setattr(services, "_mark_stored", fail)
    response = world.client(world.employee).post(upload_url(record), {"image": photo()})
    assert response.status_code == 503
    assert len(written) == 1 and files() == []


def test_upload_finishing_after_submission_is_discarded(world, monkeypatch):
    record = world.draft()
    mark_stored = services._mark_stored

    def submit_first(**kwargs):
        world.submit(record)
        return mark_stored(**kwargs)

    monkeypatch.setattr(services, "_mark_stored", submit_first)
    response = world.client(world.employee).post(upload_url(record), {"image": photo()})
    assert response.json()["code"] == "locked"
    assert files() == []


def test_upload_that_died_is_purged_after_an_hour(world, settings, monkeypatch):
    record = world.draft()

    class Killed(BaseException):
        pass

    def die(**kwargs):
        raise Killed

    monkeypatch.setattr(services, "_mark_stored", die)
    with pytest.raises(Killed):
        world.add(record)
    assert len(files()) == 1
    assert world.client(world.employee).get(upload_url(record)).json()["results"] == []
    assert services.purge_expired() == (0, 0)
    move_clock(settings, timedelta(hours=1))
    assert services.purge_expired() == (1, 0)
    assert files() == []


def test_deleting_a_draft_deletes_its_files_only_on_commit(
    world, django_capture_on_commit_callbacks
):
    record = world.draft()
    image = world.add(record)
    with django_capture_on_commit_callbacks(execute=True):
        response = world.client(world.employee).delete(
            f"/api/v1/work-in-office/{record.pk}/?version=1"
        )
        assert response.status_code == 204
        assert len(files()) == 1
    assert files() == []
    image.refresh_from_db()
    assert image.record_id is None and image.deleted_at


def test_failed_file_delete_is_retried_after_the_record_is_gone(
    world, monkeypatch, django_capture_on_commit_callbacks, caplog
):
    record = world.draft()
    image = world.add(record)

    def fail(self, name):
        raise OSError(f"cannot delete {name}")

    with monkeypatch.context() as patch:
        patch.setattr("django.core.files.storage.FileSystemStorage.delete", fail)
        with django_capture_on_commit_callbacks(execute=True):
            record.delete()
    assert len(files()) == 1
    assert image.storage_key not in caplog.text
    assert services.purge_expired() == (1, 0)
    assert files() == []


# Access


def test_who_can_see_submitted_evidence(world):
    record = world.draft()
    image = world.add(record)
    world.submit(record)
    outsider_company = Company.objects.create(name="Other", slug="other")
    denied = [
        world.member("colleague"),
        world.member("other-manager", role="manager"),
        world.member("outside-hr", role="hr_admin", company=outsider_company),
        world.member("outside-manager", role="manager", company=outsider_company),
    ]
    for member in denied:
        client = world.client(member)
        assert client.get(upload_url(record)).status_code == 404
        assert client.get(image_url(image)).status_code == 404
    assert Client().get(image_url(image)).status_code == 403
    assert not AuditEvent.objects.filter(event_type="evidence.image_viewed").exists()

    for member in (world.employee, world.manager, world.hr):
        client = world.client(member)
        assert len(client.get(upload_url(record)).json()["results"]) == 1
        response = client.get(image_url(image))
        assert response.status_code == 200
        assert response["Cache-Control"] == "private, no-store"
        assert response["X-Content-Type-Options"] == "nosniff"
        assert response["Content-Type"] == "image/jpeg"
        assert image.storage_key.split("/")[1] not in str(response.headers)
        assert response.content.startswith(b"\xff\xd8")
    views = AuditEvent.objects.filter(event_type="evidence.image_viewed").order_by("pk")
    assert [view.actor for view in views] == [world.manager.user, world.hr.user]
    assert set(views[0].metadata) == {"record_id", "actor_role", "actor_company_id"}


def test_a_tagged_colleague_never_sees_evidence(world):
    colleague = world.member("colleague")
    record = world.draft()
    image = world.add(record)
    tag_colleagues(owner=world.employee, record_id=record.pk, colleague_ids=[colleague.pk])
    world.submit(record)
    tag = record.endorsements.get()
    answer_request(colleague=colleague, endorsement_id=tag.pk, state="endorsed")

    client = world.client(colleague)
    assert client.get(image_url(image)).status_code == 404
    assert client.get(upload_url(record)).status_code == 404


def test_manager_access_follows_the_claim_owner(world):
    record = world.draft()
    image = world.add(record)
    record = world.submit(record)
    successor = world.member("successor", role="manager")
    approvals.assign_pending_record(
        hr=world.hr,
        record_id=record.pk,
        manager_id=successor.pk,
        version=record.version,
        reason="Cover",
    )
    assert world.client(world.manager).get(image_url(image)).status_code == 404
    assert world.client(successor).get(image_url(image)).status_code == 200

    record.refresh_from_db()
    approvals.approve_record(manager=successor, record_id=record.pk, version=record.version)
    assert world.client(successor).get(image_url(image)).status_code == 200
    successor.role = "employee"
    successor.save()
    assert world.client(successor).get(image_url(image)).status_code == 404


def test_unsubmitted_images_are_private_to_the_owner(world, settings):
    record = world.draft()
    draft_image = world.add(record)
    assert world.client(world.hr).get(upload_url(record)).status_code == 404
    assert world.client(world.hr).get(image_url(draft_image)).status_code == 404

    rejected = world.reject(world.submit(record))
    move_clock(settings, timedelta(minutes=1))
    added = world.add(rejected)
    for member in (world.manager, world.hr):
        client = world.client(member)
        assert client.get(image_url(draft_image)).status_code == 200
        assert client.get(image_url(added)).status_code == 404
        assert len(client.get(upload_url(record)).json()["results"]) == 1
    world.submit(rejected)
    assert world.client(world.manager).get(image_url(added)).status_code == 200


def test_answering_not_in_office_never_shows_photos_to_others(world):
    record = world.draft()
    image = world.add(record)
    world.submit(record, "not_in_office")
    services.place_hold(record_id=record.pk, actor=world.hr.user, reason="Dispute")
    hr = world.client(world.hr)
    assert hr.get(image_url(image)).status_code == 404
    assert hr.get(upload_url(record)).json()["results"] == []
    listing = hr.get(reverse("admin:evidence_evidenceimage_changelist")).content.decode()
    assert image_url(image) not in listing
    assert world.client(world.employee).get(image_url(image)).status_code == 200


def test_hr_submitting_a_draft_shows_its_photos(world, settings):
    FiscalPeriod.objects.create(
        company=world.company,
        name="FY",
        start_date=world.today - 10 * DAY,
        end_date=world.today + 30 * DAY,
        state=FiscalPeriod.State.ACTIVE,
    )
    record = world.draft()
    image = world.add(record)
    move_clock(settings, 5 * DAY)
    save_record(
        employee=world.employee,
        work_date=record.work_date,
        location_choice="in_office",
        version=record.version,
        expected_record_id=record.pk,
        actor=world.hr.user,
        override_reason="Late",
    )
    for member in (world.manager, world.hr):
        assert world.client(member).get(image_url(image)).status_code == 200


def test_view_is_not_audited_when_reading_fails_after_opening(world, monkeypatch):
    # S3 answers the open with metadata only and downloads on the first read.
    record = world.draft()
    image = world.add(record)
    world.submit(record)

    class Lazy(ContentFile):
        def read(self, *args):
            raise OSError("gone")

    monkeypatch.setattr(
        "django.core.files.storage.FileSystemStorage._open", lambda *args: Lazy(b"")
    )
    assert world.client(world.manager).get(image_url(image)).status_code == 503
    assert not AuditEvent.objects.filter(event_type="evidence.image_viewed").exists()


def test_crashed_uploads_do_not_fill_the_record(world):
    record = world.draft()
    for _ in range(3):
        services._reserve(world.employee, record.pk)
    for _ in range(3):
        world.add(record)
    with pytest.raises(ValidationError, match="at most 3"):
        world.add(record)


def test_sentry_filter_masks_file_names_everywhere():
    key = f"evidence/{'0a' * 16}.jpg"
    event = {
        "request": {"query_string": "search=Nguyen", "url": "http://x/"},
        "breadcrumbs": {"values": [{"data": {"url": f"https://s3/bucket/{key}"}}]},
        "spans": [{"description": f"PUT /bucket/{key}", "op": "http.client"}],
        "exception": {"values": ({"value": f"File does not exist: {key}"},)},
        "level": 40,
    }
    cleaned = drop_query_string(event, None)
    assert "0a0a" not in str(cleaned)
    assert cleaned["request"] == {"url": "http://x/"}
    assert cleaned["spans"][0]["description"] == "PUT /bucket/evidence/[file]"
    assert cleaned["level"] == 40


def test_missing_file_is_404_and_storage_failure_is_503_without_leaking(world, monkeypatch, caplog):
    record = world.draft()
    image = world.add(record)
    world.submit(record)
    client = world.client(world.manager)

    def fail(self, name, mode="rb"):
        raise OSError(f"broken {name}")

    with monkeypatch.context() as patch, caplog.at_level(logging.INFO):
        patch.setattr("django.core.files.storage.FileSystemStorage._open", fail)
        assert client.get(image_url(image)).status_code == 503
        assert image.storage_key not in caplog.text
    files()[0].unlink()
    assert client.get(image_url(image)).status_code == 404
    assert not AuditEvent.objects.filter(event_type="evidence.image_viewed").exists()


# Retention


def retention_paths(world):
    """Yield (path, image, expected deadline) after every transition a record can make."""
    now = timezone.now()
    hr, manager = world.hr.user, world.manager

    record = world.draft()
    image = world.add(record)
    yield "draft", image, now + 90 * DAY
    record = world.submit(record)
    yield "submission", image, None
    record = world.approve(record)
    yield "approval", image, now + 90 * DAY
    record = approvals.undo_approval(manager=manager, record_id=record.pk, version=record.version)
    yield "undo", image, None
    record = world.reject(record)
    yield "rejection", image, now + 90 * DAY
    record = world.submit(record)
    yield "resubmission", image, None
    record = reverse_approved_record(record=world.approve(record), actor=hr, reason="Mistake")
    yield "HR reversal", image, None

    period = FiscalPeriod.objects.create(
        company=world.company,
        name="FY",
        start_date=world.today - 10 * DAY,
        end_date=world.today,
        state=FiscalPeriod.State.RECONCILIATION,
        reopened_at=now,
    )
    assert approvals.expire_pending_for_period(period) == 1
    yield "expiry", image, now + 90 * DAY
    record = reverse_approved_record(record=record, actor=hr, reason="Reopened")
    yield "restored expired claim", image, None
    record = world.approve(record)
    yield "approval after restoring", image, now + 90 * DAY
    record = reverse_approved_record(record=record, actor=hr, reason="Again")
    record = world.submit(world.reject(record), "not_in_office")
    yield "corrected to not in office", image, now
    record = world.submit(record)
    yield "back in office", image, None


def test_retention_deadline_follows_every_transition(world):
    seen = {}
    for path, image, expected in retention_paths(world):
        seen[path] = (deadline(image), expected)
    assert len(seen) == 12
    assert {path: actual for path, (actual, _) in seen.items()} == {
        path: expected for path, (_, expected) in seen.items()
    }


def test_reassignment_keeps_images(world):
    ManagerAssignment.objects.all().delete()
    record = world.draft()
    image = world.add(record)
    record = world.submit(record)
    assert record.review_state == State.PENDING_ASSIGNMENT
    assert deadline(image) is None
    approvals.assign_pending_record(
        hr=world.hr,
        record_id=record.pk,
        manager_id=world.manager.pk,
        version=record.version,
        reason="New manager",
    )
    assert deadline(image) is None


def test_purge_deletes_at_the_deadline_and_repeats_safely(world, settings, capsys):
    record = world.draft()
    image = world.add(record)
    world.approve(world.submit(record))
    move_clock(settings, 90 * DAY - timedelta(seconds=1))
    call_command("purge_expired_evidence")
    assert len(files()) == 1

    move_clock(settings, 90 * DAY)
    call_command("purge_expired_evidence")
    call_command("purge_expired_evidence")
    assert "Deleted 1 evidence" in capsys.readouterr().out
    assert files() == []
    image.refresh_from_db()
    assert image.deleted_at and image.record_id == record.pk and image.byte_size
    event = AuditEvent.objects.get(event_type="evidence.image_deleted")
    assert (event.actor, event.metadata) == (None, {"record_id": record.pk})
    assert world.client(world.employee).get(image_url(image)).status_code == 404


def test_purge_survives_failures_interruption_and_missing_files(
    world, settings, monkeypatch, caplog
):
    record = world.draft()
    bad, missing, good = (world.add(record) for _ in range(3))
    world.approve(world.submit(record))
    storages["private"].delete(missing.storage_key)
    move_clock(settings, 91 * DAY)
    delete = type(storages["private"]).delete

    def flaky(self, name):
        if name == bad.storage_key:
            raise OSError(f"offline {name}")
        delete(self, name)

    with monkeypatch.context() as patch:
        patch.setattr("django.core.files.storage.FileSystemStorage.delete", flaky)
        with pytest.raises(CommandError, match="1 evidence"):
            call_command("purge_expired_evidence")
    assert bad.storage_key not in caplog.text
    assert [image.pk for image in EvidenceImage.objects.filter(deleted_at__isnull=True)] == [bad.pk]
    assert len(files()) == 1

    # Interrupted between the file delete and the row update.
    with monkeypatch.context() as patch:
        patch.setattr(services, "_audit", lambda **kwargs: 1 / 0)
        assert services.purge_expired() == (0, 1)
    assert files() == []
    assert services.purge_expired() == (1, 0)
    assert services.purge_expired() == (0, 0)
    assert not EvidenceImage.objects.filter(pk=good.pk, deleted_at__isnull=True).exists()


# Legal hold


def test_hold_blocks_purge_removal_and_draft_deletion_until_released(world, settings):
    record = world.draft()
    image = world.add(record)
    services.place_hold(record_id=record.pk, actor=world.hr.user, reason="Dispute 7")
    client = world.client(world.employee)
    assert client.get(upload_url(record)).json()["held"] is True
    assert client.delete(f"{upload_url(record)}{image.pk}/").json()["code"] == "held"
    response = client.delete(f"/api/v1/work-in-office/{record.pk}/?version=1")
    assert response.status_code == 400 and "legal hold" in response.json()["detail"]
    detail = client.get(f"/api/v1/work-in-office/{record.pk}/").content.decode()
    assert "Dispute" not in detail

    move_clock(settings, 200 * DAY)
    assert services.purge_expired() == (0, 0)
    services.release_hold(record_id=record.pk, actor=world.hr.user, reason="Closed")
    assert services.purge_expired() == (1, 0)
    assert files() == []
    events = AuditEvent.objects.filter(event_type__startswith="evidence.hold").order_by("pk")
    assert [(event.event_type, event.metadata["reason"]) for event in events] == [
        ("evidence.hold_placed", "Dispute 7"),
        ("evidence.hold_released", "Closed"),
    ]


def test_hold_placed_after_the_purge_listed_an_image_wins(world, settings, monkeypatch):
    record = world.draft()
    world.add(record)
    world.approve(world.submit(record))
    move_clock(settings, 91 * DAY)
    claim = services._claim_for_purge

    def hold_first(image_id):
        services.place_hold(record_id=record.pk, actor=world.hr.user, reason="Just in time")
        return claim(image_id)

    monkeypatch.setattr(services, "_claim_for_purge", hold_first)
    assert services.purge_expired() == (0, 0)
    assert len(files()) == 1
    assert EvidenceImage.objects.live().count() == 1


def test_hold_placed_after_the_claim_loses_completely(world, settings, monkeypatch):
    record = world.draft()
    world.add(record)
    world.approve(world.submit(record))
    move_clock(settings, 91 * DAY)
    erase = services.erase

    def hold_first(image):
        services.place_hold(record_id=record.pk, actor=world.hr.user, reason="Too late")
        assert not EvidenceImage.objects.live().exists()
        return erase(image)

    monkeypatch.setattr(services, "erase", hold_first)
    assert services.purge_expired() == (1, 0)
    assert files() == []


@pytest.mark.parametrize("role", ["employee", "manager"])
def test_only_hr_of_the_company_can_hold(world, role):
    record = world.draft()
    outsider = world.member(
        "outside", role="hr_admin", company=Company.objects.create(name="Other", slug="other")
    )
    for member in (getattr(world, role), outsider):
        with pytest.raises(ValidationError, match="Only HR/admin"):
            services.place_hold(record_id=record.pk, actor=member.user, reason="Reason")


def test_hold_in_django_admin(world):
    record = world.draft()
    image = world.add(record)
    other = Company.objects.create(name="Other", slug="other")
    foreign = save_record(
        employee=world.member("foreign", company=other),
        work_date=world.today,
        location_choice="in_office",
        save_as_draft=True,
    )
    client = world.client(world.hr)
    add_url = reverse("admin:evidence_evidencehold_add")
    for values in (
        {"record": foreign.pk, "reason": "Reason"},
        {"record": record.pk, "reason": "<b>x</b>"},
        {"record": record.pk, "reason": ""},
    ):
        assert client.post(add_url, values).status_code == 200
    assert not EvidenceHold.objects.exists()

    assert client.post(add_url, {"record": record.pk, "reason": "Dispute"}).status_code == 302
    hold = EvidenceHold.objects.get()
    assert (hold.record, hold.placed_by) == (record, world.hr.user)
    assert client.post(add_url, {"record": record.pk, "reason": "Twice"}).status_code == 200

    images_url = reverse("admin:evidence_evidenceimage_changelist")
    assert image_url(image) not in client.get(images_url).content.decode()
    world.submit(record)
    listing = client.get(images_url).content.decode()
    assert image_url(image) in listing and image.storage_key not in listing
    assert client.get(image_url(image)).status_code == 200
    change_page = client.get(reverse("admin:evidence_evidenceimage_change", args=[image.pk]))
    assert change_page.status_code == 200
    assert image.storage_key not in change_page.content.decode()

    list_url = reverse("admin:evidence_evidencehold_changelist")
    action = {"action": "release_selected", "_selected_action": hold.pk}
    assert b"Audit reason" in client.post(list_url, action).content
    client.post(list_url, {**action, "apply": "1", "audit_reason": "Closed"})
    assert not EvidenceHold.objects.exists()
    assert world.client(world.manager).get(list_url).status_code == 302
