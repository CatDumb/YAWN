import struct
from io import BytesIO

import pytest
from django.core.exceptions import ValidationError
from django.core.files.uploadedfile import SimpleUploadedFile
from PIL import Image, ImageOps, JpegImagePlugin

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


@pytest.mark.parametrize(
    ("image_format", "limit"),
    [("JPEG", "MAX_JPEG_PIXELS"), ("MPO", "MAX_JPEG_PIXELS")]
    + [("PNG", "MAX_PIXELS"), ("WEBP", "MAX_PIXELS")],
)
def test_pixel_limit_depends_on_the_format(monkeypatch, image_format, limit):
    options = {"save_all": True, "append_images": [Image.new("RGB", (40, 20))]}
    source = upload(image_format, **(options if image_format == "MPO" else {}))
    monkeypatch.setattr(images, "MAX_PIXELS", 100)
    monkeypatch.setattr(images, "MAX_JPEG_PIXELS", 100)
    with pytest.raises(ValidationError, match="dimensions"):
        sanitize_image(source)
    monkeypatch.setattr(images, limit, 800)
    assert sanitize_image(source)[1:] == (40, 20)


def test_a_50_megapixel_phone_photo_is_accepted_and_never_fully_decoded(monkeypatch):
    exif = Image.Exif()
    exif[0x0112] = 6
    decoded = []
    load = JpegImagePlugin.JpegImageFile.load
    monkeypatch.setattr(
        JpegImagePlugin.JpegImageFile, "load", lambda self: (decoded.append(self.size), load(self))
    )
    _, width, height = sanitize_image(upload(size=(8160, 6144), exif=exif))
    assert (width, height) == (1928, 2560)
    assert max(decoded[0]) <= 4080


@pytest.mark.parametrize("mode", ["1", "P", "I;16", "LA", "RGBA"])
def test_large_images_of_every_png_mode_are_scaled(mode):
    source = upload("PNG", size=(5120, 100), mode="L")
    if mode != "L":
        buffer = BytesIO()
        Image.new(mode, (5120, 100)).save(buffer, format="PNG")
        source = SimpleUploadedFile("photo", buffer.getvalue())
    assert sanitize_image(source)[1:] == (2560, 50)


def test_extreme_aspect_ratio_is_scaled():
    assert sanitize_image(upload(size=(60_000, 1)))[1:] == (2560, 1)


@pytest.mark.parametrize("orientation", range(1, 9))
def test_every_orientation_matches_pillow(orientation):
    corners = Image.new("RGB", (64, 32), "white")
    corners.paste("red", (0, 0, 16, 16))
    corners.paste("blue", (48, 0, 64, 16))
    exif = Image.Exif()
    exif[0x0112] = orientation
    buffer = BytesIO()
    corners.save(buffer, format="PNG", exif=exif)
    expected = ImageOps.exif_transpose(Image.open(buffer)).convert("RGB")
    content, *size = sanitize_image(SimpleUploadedFile("p", buffer.getvalue()))
    result = Image.open(BytesIO(content))
    assert tuple(size) == expected.size
    for x in (4, expected.width - 5):
        for y in (4, expected.height - 5):
            pairs = zip(result.getpixel((x, y)), expected.getpixel((x, y)), strict=True)
            assert all(abs(a - b) < 40 for a, b in pairs)


def test_odd_metadata_does_not_reject_the_photo():
    # Orientation 6 next to a text tag wrongly typed as RATIONAL, which Pillow cannot rewrite.
    entries = struct.pack("<HHII", 0x010E, 5, 1, 50) + struct.pack("<HHIHH", 0x0112, 3, 1, 6, 0)
    tiff = b"II*\0" + struct.pack("<IH", 8, 2) + entries + bytes(4)
    exif = b"Exif\0\0" + tiff.ljust(50, b"\0") + struct.pack("<II", 1, 2)
    assert sanitize_image(upload(exif=exif))[1:] == (20, 40)
    broken = b"Exif\0\0II*\0" + b"\xff" * 40
    assert sanitize_image(upload(exif=broken))[1:] == (40, 20)


def test_byte_limit_is_enforced(monkeypatch):
    monkeypatch.setattr(images, "MAX_UPLOAD_BYTES", 10)
    with pytest.raises(ValidationError, match="5 MB"):
        sanitize_image(upload())
