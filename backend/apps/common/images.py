import warnings
from io import BytesIO

from django.core.exceptions import ValidationError
from PIL import Image, ImageOps

ALLOWED_FORMATS = ("JPEG", "PNG", "WEBP")
MAX_UPLOAD_BYTES = 5 * 1024 * 1024
MAX_PIXELS = 40_000_000
MAX_SIDE = 2560


def sanitize_image(upload):
    """Return (jpeg_bytes, width, height) rebuilt from pixels only, or raise ValidationError."""
    if upload.size > MAX_UPLOAD_BYTES:
        raise ValidationError("Image must be 5 MB or smaller.")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", Image.DecompressionBombWarning)
            with Image.open(upload, formats=ALLOWED_FORMATS) as source:
                # Check dimensions from the header, before any pixels are decoded.
                if source.width * source.height > MAX_PIXELS:
                    raise ValidationError("Image dimensions are too large.")
                oriented = ImageOps.exif_transpose(source).convert("RGBA")
    except ValidationError:
        raise
    except (OSError, SyntaxError, ValueError, Image.DecompressionBombError) as error:
        raise ValidationError("Upload a valid JPEG, PNG, or WebP image.") from error
    oriented.thumbnail((MAX_SIDE, MAX_SIDE))
    # Pasting onto a new image leaves EXIF, comments and colour profiles behind.
    clean = Image.new("RGB", oriented.size, "white")
    clean.paste(oriented, mask=oriented.getchannel("A"))
    output = BytesIO()
    clean.save(output, format="JPEG", quality=85)
    return output.getvalue(), clean.width, clean.height
