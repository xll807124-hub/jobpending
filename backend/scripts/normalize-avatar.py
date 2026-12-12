"""Decode an uploaded image and emit the same bounded PNG for auditing and storage."""
import io
import sys

from PIL import Image, ImageOps

Image.MAX_IMAGE_PIXELS = 4096 * 4096
try:
    payload = sys.stdin.buffer.read(2 * 1024 * 1024 + 1)
    if len(payload) > 2 * 1024 * 1024:
        raise ValueError("image too large")
    with Image.open(io.BytesIO(payload), formats=["JPEG", "PNG", "WEBP"]) as source:
        if source.width * source.height > Image.MAX_IMAGE_PIXELS or getattr(source, "is_animated", False):
            raise ValueError("unsupported image dimensions or animation")
        image = ImageOps.exif_transpose(source).convert("RGBA")
        # Pillow < 9.1 has Image.LANCZOS; 9.1+ moved it to Image.Resampling.LANCZOS.
        resample = getattr(getattr(Image, "Resampling", Image), "LANCZOS", Image.LANCZOS)
        image.thumbnail((640, 640), resample)
        image.info.clear()
        image.save(sys.stdout.buffer, format="PNG")
except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
    sys.exit(2)
