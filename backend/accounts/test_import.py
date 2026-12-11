from django.contrib.auth import get_user_model
from django.test import override_settings
from rest_framework.test import APITestCase

from .models import AuditEntry
from .test_admin_api import ADMIN, EDITOR, FakeDirectory, headers, seed

User = get_user_model()
URL = "/api/admin/users/import/"


@override_settings(FIBERLINE_DIRECTORY_CLASS="accounts.test_admin_api.FakeDirectory")
class ImportUsersTests(APITestCase):
    def setUp(self):
        FakeDirectory.users = {}
        seed("asha", "admin")
        seed("ravi", "editor")

    def post(self, text, dry_run=False, who=ADMIN):
        return self.client.post(URL, {"csv": text, "dry_run": dry_run}, format="json", headers=who)

    def test_imports_with_defaults_and_generated_passwords(self):
        text = "﻿Email,Name,Role\nmeera.k@example.com,,editor\nsam@example.com,Sam Roy,\n"
        r = self.post(text)
        self.assertEqual(r.status_code, 201, r.data)
        created = {u["username"]: u for u in r.data["created"]}
        self.assertEqual(set(created), {"meera.k", "sam"})
        self.assertEqual(created["meera.k"]["display_name"], "Meera K")
        self.assertEqual(created["sam"]["role"], "viewer")
        for u in created.values():
            self.assertGreaterEqual(len(u["temporary_password"]), 16)
            self.assertNotEqual(u["temporary_password"], u["email"])
            self.assertEqual(FakeDirectory.users[u["username"]].password, u["temporary_password"])
            self.assertTrue(User.objects.get(username=u["username"]).must_change_password)
        self.assertEqual(AuditEntry.objects.filter(action="user.create", details__source="csv").count(), 2)
        self.assertFalse(any("password" in str(e.details) for e in AuditEntry.objects.all()))

    def test_any_bad_row_adds_nobody(self):
        text = "username,email,role\nnew1,new1@example.com,viewer\nravi,x@example.com,viewer\nnew2,not-an-email,boss\nnew3,new1@example.com,\n"
        r = self.post(text)
        self.assertEqual(r.status_code, 400)
        lines = {e["line"]: " ".join(e["messages"]) for e in r.data["errors"]}
        self.assertIn("already exists", lines[3])
        self.assertIn("email", lines[4])
        self.assertIn("role", lines[4])
        self.assertIn("also on line 2", lines[5])
        self.assertNotIn("new1", FakeDirectory.users)

    def test_dry_run_checks_only(self):
        r = self.post("email\nanu@example.com\n", dry_run=True)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.data["errors"], [])
        self.assertEqual(r.data["rows"][0]["username"], "anu")
        self.assertNotIn("anu", FakeDirectory.users)

    def test_needs_email_column_and_rows(self):
        self.assertEqual(self.post("name\nAsha\n").status_code, 400)
        self.assertEqual(self.post("email\n\n").status_code, 400)

    def test_admins_only(self):
        self.assertEqual(self.post("email\na@example.com\n", who=EDITOR).status_code, 403)

    def test_existing_email_is_refused(self):
        r = self.post("email,username\nravi@example.com,ravi2\n")
        self.assertEqual(r.status_code, 400)
        self.assertIn("belongs to ravi", r.data["errors"][0]["messages"][0])


@override_settings(FIBERLINE_DIRECTORY_CLASS="accounts.test_admin_api.FakeDirectory")
class ForcedPasswordChangeTests(APITestCase):
    def setUp(self):
        FakeDirectory.users = {}
        seed("asha", "admin")

    def test_new_user_must_change_password_first(self):
        r = self.client.post(
            "/api/admin/users/",
            {"username": "neha", "display_name": "Neha", "email": "neha@example.com", "role": "editor"},
            format="json",
            headers=ADMIN,
        )
        temp = r.data["temporary_password"]
        neha = headers("neha", "fiberline-editors")
        me = self.client.get("/api/me/", headers=neha)
        self.assertTrue(me.data["must_change_password"])
        blocked = self.client.get("/api/workspaces/", headers=neha)
        self.assertEqual(blocked.status_code, 403)
        self.assertEqual(blocked.data["detail"].code, "password_change_required")
        ok = self.client.post(
            "/api/me/password/", {"current_password": temp, "new_password": "my-own-password-1"}, format="json", headers=neha
        )
        self.assertEqual(ok.status_code, 204)
        self.assertFalse(self.client.get("/api/me/", headers=neha).data["must_change_password"])
        self.assertEqual(self.client.get("/api/workspaces/", headers=neha).status_code, 200)

    def test_reset_sets_the_flag_again(self):
        seed("ravi", "editor")
        self.client.post("/api/admin/users/ravi/reset-password/", headers=ADMIN)
        self.assertTrue(User.objects.get(username="ravi").must_change_password)
