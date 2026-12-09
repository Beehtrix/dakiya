"""Encryption at rest for secret values (variable values, request auth settings).

Values are encrypted with Fernet (AES-128-CBC with HMAC-SHA256, authenticated). The Fernet key is
derived with HKDF from FIBERLINE_ENCRYPTION_KEY, so any long random string works as the key.

Rotation: put the new key in FIBERLINE_ENCRYPTION_KEY and the old one in
FIBERLINE_ENCRYPTION_OLD_KEYS, restart, run `manage.py rotate_encryption_key`, then remove the old
key. Reads accept every listed key; writes always use the current one.

Stored values start with PREFIX. Values without it are from before encryption and are read as
they are; the migration that introduced encryption rewrote them all.
"""

import base64

from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from django.conf import settings

PREFIX = "fl1:"
MIN_KEY_LENGTH = 32
_HKDF_INFO = b"fiberline field encryption v1"


class DecryptionError(Exception):
    """A stored value cannot be decrypted with any configured key."""


def _fernet(secret: str) -> Fernet:
    derived = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=_HKDF_INFO).derive(secret.encode())
    return Fernet(base64.urlsafe_b64encode(derived))


def _cipher() -> MultiFernet:
    current = settings.FIBERLINE_ENCRYPTION_KEY
    if len(current) < MIN_KEY_LENGTH:
        raise RuntimeError(f"FIBERLINE_ENCRYPTION_KEY must be at least {MIN_KEY_LENGTH} characters.")
    return MultiFernet([_fernet(current)] + [_fernet(k) for k in settings.FIBERLINE_ENCRYPTION_OLD_KEYS])


def is_encrypted(stored: str) -> bool:
    return isinstance(stored, str) and stored.startswith(PREFIX)


def encrypt(text: str) -> str:
    return PREFIX + _cipher().encrypt(text.encode()).decode()


def decrypt(stored: str) -> str:
    if not is_encrypted(stored):
        return stored
    try:
        return _cipher().decrypt(stored[len(PREFIX):].encode()).decode()
    except InvalidToken as exc:
        raise DecryptionError(
            "A stored secret cannot be decrypted. Check FIBERLINE_ENCRYPTION_KEY and FIBERLINE_ENCRYPTION_OLD_KEYS."
        ) from exc
