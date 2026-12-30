from io import StringIO

from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import connection
from django.test import TestCase, override_settings

from config.encryption import PREFIX, DecryptionError, decrypt, encrypt

from .models import ApiRequest, Collection, Variable, Workspace

KEY_A = "a" * 40
KEY_B = "b" * 40


def raw(table, column, pk):
    with connection.cursor() as cursor:
        cursor.execute(f"SELECT {column} FROM {table} WHERE id = %s", [pk])
        return cursor.fetchone()[0]


def set_raw(table, column, pk, value):
    with connection.cursor() as cursor:
        cursor.execute(f"UPDATE {table} SET {column} = %s WHERE id = %s", [value, pk])


class EncryptionAtRestTests(TestCase):
    def setUp(self):
        ws = Workspace.objects.create(name="W")
        self.collection = Collection.objects.create(workspace=ws, name="C")

    def test_variable_value_is_stored_encrypted_and_read_plain(self):
        v = Variable.objects.create(collection=self.collection, key="token", value="s3cret-value", is_secret=True)
        stored = raw("workspaces_variable", "value", v.id)
        self.assertTrue(stored.startswith(PREFIX))
        self.assertNotIn("s3cret-value", stored)
        self.assertEqual(Variable.objects.get(id=v.id).value, "s3cret-value")

    def test_equal_values_encrypt_differently(self):
        self.assertNotEqual(encrypt("same"), encrypt("same"))

    def test_auth_config_is_stored_encrypted(self):
        r = ApiRequest.objects.create(
            collection=self.collection, name="R", method="GET", url="https://x",
            auth_type="bearer", auth_config={"token": "tok-123"},
        )
        stored = raw("workspaces_apirequest", "auth_config", r.id)
        self.assertIn(PREFIX, stored)
        self.assertNotIn("tok-123", stored)
        self.assertEqual(ApiRequest.objects.get(id=r.id).auth_config, {"token": "tok-123"})

    def test_values_from_before_encryption_are_still_readable(self):
        v = Variable.objects.create(collection=self.collection, key="k", value="x")
        set_raw("workspaces_variable", "value", v.id, "plain old value")
        self.assertEqual(Variable.objects.get(id=v.id).value, "plain old value")
        r = ApiRequest.objects.create(collection=self.collection, name="R", method="GET", url="https://x")
        set_raw("workspaces_apirequest", "auth_config", r.id, '{"token": "old"}')
        self.assertEqual(ApiRequest.objects.get(id=r.id).auth_config, {"token": "old"})

    def test_plain_text_that_looks_like_ciphertext_round_trips(self):
        v = Variable.objects.create(collection=self.collection, key="k", value=PREFIX + "not really")
        self.assertEqual(Variable.objects.get(id=v.id).value, PREFIX + "not really")

    def test_auth_config_string_that_looks_like_ciphertext_round_trips(self):
        r = ApiRequest.objects.create(
            collection=self.collection, name="R", method="GET", url="https://x", auth_config=PREFIX + "not really"
        )
        stored = raw("workspaces_apirequest", "auth_config", r.id)
        self.assertIn(PREFIX, stored)
        self.assertNotIn("not really", stored)
        self.assertEqual(ApiRequest.objects.get(id=r.id).auth_config, PREFIX + "not really")

    def test_api_returns_plain_value_to_readers(self):
        v = Variable.objects.create(collection=self.collection, key="k", value="visible")
        self.assertEqual(Variable.objects.filter(collection=self.collection).first().value, "visible")
        self.assertTrue(raw("workspaces_variable", "value", v.id).startswith(PREFIX))

    @override_settings(DAKIYA_ENCRYPTION_KEY=KEY_A, DAKIYA_ENCRYPTION_OLD_KEYS=[])
    def test_wrong_key_fails_loudly(self):
        token = encrypt("x")
        with override_settings(DAKIYA_ENCRYPTION_KEY=KEY_B):
            with self.assertRaises(DecryptionError):
                decrypt(token)

    @override_settings(DAKIYA_ENCRYPTION_KEY="short")
    def test_short_key_is_refused(self):
        with self.assertRaises(RuntimeError):
            encrypt("x")

    def test_rotation_re_encrypts_with_the_new_key(self):
        with override_settings(DAKIYA_ENCRYPTION_KEY=KEY_A, DAKIYA_ENCRYPTION_OLD_KEYS=[]):
            v = Variable.objects.create(collection=self.collection, key="k", value="rotate me")
            r = ApiRequest.objects.create(
                collection=self.collection, name="R", method="GET", url="https://x", auth_config={"token": "t"}
            )
        with override_settings(DAKIYA_ENCRYPTION_KEY=KEY_B, DAKIYA_ENCRYPTION_OLD_KEYS=[KEY_A]):
            out = StringIO()
            call_command("rotate_encryption_key", stdout=out)
            self.assertIn("Variable.value: 1 re-encrypted", out.getvalue())
        with override_settings(DAKIYA_ENCRYPTION_KEY=KEY_B, DAKIYA_ENCRYPTION_OLD_KEYS=[]):
            self.assertEqual(Variable.objects.get(id=v.id).value, "rotate me")
            self.assertEqual(ApiRequest.objects.get(id=r.id).auth_config, {"token": "t"})
            call_command("rotate_encryption_key", "--check", stdout=StringIO())

    def test_check_reports_undecryptable_values(self):
        with override_settings(DAKIYA_ENCRYPTION_KEY=KEY_A, DAKIYA_ENCRYPTION_OLD_KEYS=[]):
            Variable.objects.create(collection=self.collection, key="k", value="v")
        with override_settings(DAKIYA_ENCRYPTION_KEY=KEY_B, DAKIYA_ENCRYPTION_OLD_KEYS=[]):
            with self.assertRaises(CommandError):
                call_command("rotate_encryption_key", "--check", stdout=StringIO())
