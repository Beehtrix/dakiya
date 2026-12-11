"""Checks screenshots sent as base64. The type comes from the file's own bytes, never the name."""

import base64
import binascii

from rest_framework import serializers

MAX_IMAGES = 5
MAX_IMAGE_BYTES = 5 * 1024 * 1024

# SVG is left out on purpose: it can carry scripts.
SIGNATURES = (
    (b"\x89PNG\r\n\x1a\n", "image/png"),
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"GIF87a", "image/gif"),
    (b"GIF89a", "image/gif"),
)


def sniff(data: bytes) -> str | None:
    for prefix, content_type in SIGNATURES:
        if data.startswith(prefix):
            return content_type
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


class ImageInput(serializers.Serializer):
    name = serializers.CharField(max_length=120, allow_blank=True, default="screenshot")
    data = serializers.CharField(write_only=True)

    def validate(self, attrs):
        raw = attrs["data"]
        if len(raw) > MAX_IMAGE_BYTES * 4 // 3 + 16:
            raise serializers.ValidationError(f"An image can be at most {MAX_IMAGE_BYTES // (1024 * 1024)} MB.")
        try:
            data = base64.b64decode(raw, validate=True)
        except (binascii.Error, ValueError):
            raise serializers.ValidationError("The image is not valid.")
        if len(data) > MAX_IMAGE_BYTES:
            raise serializers.ValidationError(f"An image can be at most {MAX_IMAGE_BYTES // (1024 * 1024)} MB.")
        content_type = sniff(data)
        if not content_type:
            raise serializers.ValidationError("Only PNG, JPEG, GIF and WebP images are allowed.")
        name = "".join(c for c in attrs["name"] if c.isprintable() and c not in '/\\<>"').strip()[:120]
        return {"name": name or "screenshot", "content_type": content_type, "bytes": data}
