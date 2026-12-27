from io import BytesIO

import pytest
from django.core.exceptions import ValidationError
from django.core.files.uploadedfile import SimpleUploadedFile
from PIL import Image

from apps.common import images
from apps.common.images import sanitize_image


def upload(image_format="JPEG", size=(40, 20), mode="RGB", **save_options):
    buffer = BytesIO()
    Image.new(mode, size, "red").save(buffer, format=image_format, **save_options)
    return SimpleUploadedFile("photo", buffer.getvalue())


@pytest.mark.parametrize("image_format", ["JPEG", "PNG", "WEBP"])
def test_supported_formats_become_jpeg(image_format):
    content, width, height = sanitize_image(upload(image_format))
    with Image.open(BytesIO(content)) as result:
        assert result.format == "JPEG"
        assert result.size == (width, height) == (40, 20)


def test_metadata_is_dropped_and_orientation_applied():
    exif = Image.Exif()
    exif[0x0112] = 6
    exif[0x010E] = "secret-description"
    source = upload(exif=exif, comment=b"secret-comment")
    assert b"secret-description" in source.read() and source.seek(0) == 0
    content, width, height = sanitize_image(source)
    assert (width, height) == (20, 40)
    assert b"secret" not in content
    with Image.open(BytesIO(content)) as result:
        assert not result.getexif()


def test_transparent_png_gets_white_background():
    buffer = BytesIO()
    Image.new("RGBA", (4, 4), (255, 0, 0, 0)).save(buffer, format="PNG")
    content, _, _ = sanitize_image(SimpleUploadedFile("p", buffer.getvalue()))
    with Image.open(BytesIO(content)) as result:
        assert min(result.getpixel((1, 1))) > 250


def test_large_image_is_scaled_down():
    _, width, height = sanitize_image(upload(size=(5120, 100)))
    assert (width, height) == (images.MAX_SIDE, 50)


@pytest.mark.parametrize(
    "bad",
    [
        SimpleUploadedFile("a.jpg", b""),
        SimpleUploadedFile("a.jpg", b"<svg onload=alert(1)>"),
        SimpleUploadedFile("a.jpg", b"\xff\xd8\xff\xe0truncated"),
        upload("GIF"),
    ],
)
def test_invalid_content_is_rejected(bad):
    with pytest.raises(ValidationError):
        sanitize_image(bad)


def test_truncated_image_is_rejected():
    whole = upload(size=(400, 400)).read()
    with pytest.raises(ValidationError):
        sanitize_image(SimpleUploadedFile("a.jpg", whole[: len(whole) // 2]))


def test_size_limits_are_enforced(monkeypatch):
    monkeypatch.setattr(images, "MAX_PIXELS", 100)
    with pytest.raises(ValidationError, match="dimensions"):
        sanitize_image(upload())
    monkeypatch.setattr(images, "MAX_UPLOAD_BYTES", 10)
    with pytest.raises(ValidationError, match="5 MB"):
        sanitize_image(upload())
