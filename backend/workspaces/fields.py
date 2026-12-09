"""Model fields that encrypt their value at rest. See config/encryption.py.

Every save encrypts with a fresh random IV, so equal values look different in the database.
Do not filter or order by these fields: lookups would compare ciphertext.
"""

import json

from django.db import models

from config.encryption import decrypt, encrypt, is_encrypted


class EncryptedTextField(models.TextField):
    def from_db_value(self, value, expression, connection):
        return None if value is None else decrypt(value)

    def get_prep_value(self, value):
        value = super().get_prep_value(value)
        # Always encrypted, also text that happens to look like ciphertext.
        return None if value is None else encrypt(value)


class EncryptedJSONField(models.JSONField):
    """Stores the encrypted JSON text as a JSON string, so the column stays valid JSON
    and no schema change is needed."""

    def from_db_value(self, value, expression, connection):
        value = super().from_db_value(value, expression, connection)
        if is_encrypted(value):
            return json.loads(decrypt(value))
        return value

    def get_prep_value(self, value):
        if value is None or is_encrypted(value):
            return super().get_prep_value(value)
        return super().get_prep_value(encrypt(json.dumps(value, cls=self.encoder)))
