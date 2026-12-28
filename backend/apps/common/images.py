import warnings
from io import BytesIO

from django.core.exceptions import ValidationError
from PIL import ExifTags, Image

ALLOWED_FORMATS = ("JPEG", "PNG", "WEBP")
MAX_UPLOAD_BYTES = 5 * 1024 * 1024
# Two web workers may each decode one image at once. A JPEG can be decoded at reduced size, so an
# ordinary 50-megapixel phone photo needs less memory than a 16-megapixel PNG or WebP.
MAX_PIXELS = 16_000_000
MAX_JPEG_PIXELS = 52_000_000
MAX_SIDE = 2560


ROTATIONS = {
    2: Image.Transpose.FLIP_LEFT_RIGHT,
    3: Image.Transpose.ROTATE_180,
    4: Image.Transpose.FLIP_TOP_BOTTOM,
    5: Image.Transpose.TRANSPOSE,
    6: Image.Transpose.ROTATE_270,
    7: Image.Transpose.TRANSVERSE,
    8: Image.Transpose.ROTATE_90,
}


def _rotation(source):
    try:
        return ROTATIONS.get(source.getexif().get(ExifTags.Base.Orientation))
    except Exception:
        # Pillow raises many error types on odd metadata. The pixels are fine, so keep the photo.
        return None


def sanitize_image(upload):
    """Return (jpeg_bytes, width, height) rebuilt from pixels only, or raise ValidationError."""
    if upload.size > MAX_UPLOAD_BYTES:
        raise ValidationError("Image must be 5 MB or smaller.")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", Image.DecompressionBombWarning)
            with Image.open(upload, formats=ALLOWED_FORMATS) as source:
                # Check dimensions from the header, before any pixels are decoded.
                # Many phones write JPEG files that Pillow reports as MPO, so test for the others.
                limit = MAX_PIXELS if source.format in ("PNG", "WEBP") else MAX_JPEG_PIXELS
                if source.width * source.height > limit:
                    raise ValidationError("Image dimensions are too large.", code="too_many_pixels")
                # Palette images can only be scaled well in full colour.
                image = source.convert("RGBA") if source.mode in ("1", "P") else source
                # Shrink first: a JPEG is then decoded at reduced size, and the rest stays small.
                scale = min(1, MAX_SIDE / max(image.size))
                image.draft(None, [max(1, int(side * scale)) for side in image.size])
                image.thumbnail((MAX_SIDE, MAX_SIDE))
                oriented = image.convert("RGBA")
                if (rotation := _rotation(source)) is not None:
                    oriented = oriented.transpose(rotation)
    except ValidationError:
        raise
    except (OSError, SyntaxError, ValueError, Image.DecompressionBombError) as error:
        raise ValidationError("Upload a valid JPEG, PNG, or WebP image.") from error
    # Pasting onto a new image leaves EXIF, comments and colour profiles behind.
    clean = Image.new("RGB", oriented.size, "white")
    clean.paste(oriented, mask=oriented.getchannel("A"))
    output = BytesIO()
    clean.save(output, format="JPEG", quality=85)
    return output.getvalue(), clean.width, clean.height
