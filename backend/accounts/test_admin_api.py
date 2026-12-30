from unittest import mock

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import override_settings
from django.utils import timezone
from ldap3.core.exceptions import LDAPException
from rest_framework.test import APITestCase

from workspaces.models import Collection, CollectionMember, Role, Workspace, WorkspaceMember, WorkspacePresence

from .directory import ROLES, DirectoryUnavailable, DirectoryUser, LdapDirectory, UserExists, UserNotFound
from .models import AuditEntry

User = get_user_model()


class FakeDirectory:
    """In-memory stand-in for LdapDirectory with the same behaviour."""

    users: dict = {}

    def _copy(self, u):
        return DirectoryUser(u.username, u.display_name, u.email, u.role, u.active)

    def list_users(self):
        return [self._copy(u) for _, u in sorted(self.users.items())]

    def get_user(self, username):
        if username not in self.users:
            raise UserNotFound(f'No user "{username}".')
        return self._copy(self.users[username])

    def check_password(self, username, password):
        return self.users[username].password == password

    def create_user(self, username, display_name, email, role, password):
        if username in self.users:
            raise UserExists(f'A user "{username}" already exists.')
        u = DirectoryUser(username, display_name, email, role, True)
        u.password = password
        self.users[username] = u
        return self._copy(u)

    def update_user(self, username, *, display_name=None, email=None, role=None, active=None):
        u = self.users[username]
        if display_name is not None:
            u.display_name = display_name
        if email is not None:
            u.email = email
        if role is not None:
            u.role = role
        if active is not None:
            u.active = active
        return self._copy(u)

    def set_password(self, username, password):
        self.get_user(username)
        self.users[username].password = password

    def delete_user(self, username):
        self.get_user(username)
        del self.users[username]


def seed(username, role="viewer", active=True, password="old-password-123"):
    u = DirectoryUser(username, username.title(), f"{username}@example.com", role, active)
    u.password = password
    FakeDirectory.users[username] = u


def headers(username, groups):
    return {"Remote-User": username, "Remote-Groups": groups, "Remote-Email": f"{username}@example.com"}


ADMIN = headers("asha", "dakiya-admins")
EDITOR = headers("ravi", "dakiya-editors")


@override_settings(
    DAKIYA_DIRECTORY_CLASS="accounts.test_admin_api.FakeDirectory",
    CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}},
)
class AdminApiTests(APITestCase):
    def setUp(self):
        cache.clear()
        FakeDirectory.users = {}
        seed("asha", "admin")
        seed("ravi", "editor")

    def call(self, method, url, who, data=None):
        return getattr(self.client, method)(url, data, format="json", headers=who)

    # ---------- access ----------

    def test_non_admin_is_refused(self):
        for method, url in [
            ("get", "/api/admin/users/"),
            ("post", "/api/admin/users/"),
            ("patch", "/api/admin/users/asha/"),
            ("delete", "/api/admin/users/asha/"),
            ("post", "/api/admin/users/asha/reset-password/"),
            ("get", "/api/admin/audit/"),
        ]:
            self.assertEqual(self.call(method, url, EDITOR, {}).status_code, 403, url)
        self.assertEqual(FakeDirectory.users["asha"].role, "admin")

    def test_admin_lists_users_with_access_counts(self):
        ravi = User.objects.create(username="ravi")
        ws = Workspace.objects.create(name="W")
        WorkspaceMember.objects.create(workspace=ws, user=ravi, role="editor")
        col = Collection.objects.create(workspace=ws, name="C")
        CollectionMember.objects.create(collection=col, user=ravi, role="viewer")
        res = self.call("get", "/api/admin/users/", ADMIN)
        self.assertEqual(res.status_code, 200)
        row = next(r for r in res.json() if r["username"] == "ravi")
        self.assertEqual((row["role"], row["workspaces"], row["collections"]), ("editor", 1, 1))

    # ---------- create ----------

    def test_create_returns_temporary_password_once_and_audits(self):
        res = self.call(
            "post", "/api/admin/users/", ADMIN,
            {"username": "meera", "display_name": "Meera K", "email": "meera@example.com", "role": "viewer"},
        )
        self.assertEqual(res.status_code, 201)
        temp = res.json()["temporary_password"]
        self.assertGreaterEqual(len(temp), 16)
        self.assertEqual(FakeDirectory.users["meera"].password, temp)
        entry = AuditEntry.objects.get(action="user.create")
        self.assertEqual((entry.actor_username, entry.target), ("asha", "meera"))
        self.assertNotIn(temp, str(entry.details))
        # Not shown again anywhere.
        self.assertNotIn(temp, self.call("get", "/api/admin/users/", ADMIN).content.decode())

    def test_create_validates_username_and_duplicates(self):
        bad = self.call("post", "/api/admin/users/", ADMIN,
                        {"username": "Bad Name", "display_name": "X", "email": "x@example.com", "role": "viewer"})
        self.assertEqual(bad.status_code, 400)
        dup = self.call("post", "/api/admin/users/", ADMIN,
                        {"username": "ravi", "display_name": "X", "email": "x@example.com", "role": "viewer"})
        self.assertEqual(dup.status_code, 409)
        role = self.call("post", "/api/admin/users/", ADMIN,
                         {"username": "neha", "display_name": "X", "email": "x@example.com", "role": "owner"})
        self.assertEqual(role.status_code, 400)

    # ---------- update ----------

    def test_change_role_and_disable(self):
        User.objects.create(username="ravi")
        res = self.call("patch", "/api/admin/users/ravi/", ADMIN, {"role": "viewer"})
        self.assertEqual(res.json()["role"], "viewer")
        res = self.call("patch", "/api/admin/users/ravi/", ADMIN, {"active": False})
        self.assertFalse(res.json()["active"])
        self.assertFalse(User.objects.get(username="ravi").is_active)
        self.assertEqual(AuditEntry.objects.filter(action="user.update").count(), 2)
        # A disabled user is refused by the API at once.
        self.assertEqual(self.call("get", "/api/workspaces/", headers("ravi", "dakiya-viewers")).status_code, 401)
        # Enabling again lets them back in.
        self.call("patch", "/api/admin/users/ravi/", ADMIN, {"active": True})
        self.assertTrue(User.objects.get(username="ravi").is_active)

    def test_admin_cannot_demote_disable_or_delete_self(self):
        seed("kiran", "admin")
        for method, data in [("patch", {"role": "viewer"}), ("patch", {"active": False}), ("delete", None)]:
            res = self.call(method, "/api/admin/users/asha/", ADMIN, data)
            self.assertEqual(res.status_code, 400)
        self.assertEqual(FakeDirectory.users["asha"].role, "admin")

    def test_last_active_admin_cannot_be_removed(self):
        # asha is the only active admin. kiran still holds an admin session at the gateway.
        seed("kiran", "admin", active=False)
        kiran = headers("kiran", "dakiya-admins")
        self.assertEqual(self.call("delete", "/api/admin/users/asha/", kiran).status_code, 400)
        self.assertEqual(self.call("patch", "/api/admin/users/asha/", kiran, {"role": "editor"}).status_code, 400)
        # With a second active admin, the change is allowed.
        FakeDirectory.users["kiran"].active = True
        self.assertEqual(self.call("patch", "/api/admin/users/asha/", kiran, {"role": "editor"}).status_code, 200)

    def test_unknown_user_is_404(self):
        self.assertEqual(self.call("patch", "/api/admin/users/nobody/", ADMIN, {"role": "viewer"}).status_code, 404)

    # ---------- delete, reset, revoke ----------

    def test_delete_removes_from_directory_and_disables_local_record(self):
        User.objects.create(username="ravi")
        self.assertEqual(self.call("delete", "/api/admin/users/ravi/", ADMIN).status_code, 204)
        self.assertNotIn("ravi", FakeDirectory.users)
        self.assertFalse(User.objects.get(username="ravi").is_active)

    def test_delete_clears_memberships_and_presence_before_recreate(self):
        ravi = User.objects.create(username="ravi")
        ws = Workspace.objects.create(name="W")
        col = Collection.objects.create(workspace=ws, name="C")
        WorkspaceMember.objects.create(workspace=ws, user=ravi, role=Role.EDITOR)
        CollectionMember.objects.create(collection=col, user=ravi, role=Role.VIEWER)
        WorkspacePresence.objects.create(workspace=ws, user=ravi, seen_at=timezone.now())

        self.assertEqual(self.call("delete", "/api/admin/users/ravi/", ADMIN).status_code, 204)
        self.assertFalse(WorkspaceMember.objects.filter(user=ravi).exists())
        self.assertFalse(CollectionMember.objects.filter(user=ravi).exists())
        self.assertFalse(WorkspacePresence.objects.filter(user=ravi).exists())

        created = self.call(
            "post", "/api/admin/users/", ADMIN,
            {"username": "ravi", "display_name": "New Ravi", "email": "ravi2@example.com", "role": "viewer"},
        )
        self.assertEqual(created.status_code, 201)
        self.assertFalse(WorkspaceMember.objects.filter(user=ravi).exists())
        self.assertFalse(CollectionMember.objects.filter(user=ravi).exists())
        self.assertFalse(WorkspacePresence.objects.filter(user=ravi).exists())

    def test_delete_blocks_sole_workspace_admin(self):
        ravi = User.objects.create(username="ravi")
        ws = Workspace.objects.create(name="SoloWS")
        WorkspaceMember.objects.create(workspace=ws, user=ravi, role=Role.ADMIN)

        res = self.call("delete", "/api/admin/users/ravi/", ADMIN)
        self.assertEqual(res.status_code, 400)
        self.assertIn("ravi", FakeDirectory.users)
        self.assertTrue(WorkspaceMember.objects.filter(workspace=ws, user=ravi, role=Role.ADMIN).exists())

    def test_reset_password(self):
        res = self.call("post", "/api/admin/users/ravi/reset-password/", ADMIN)
        self.assertEqual(FakeDirectory.users["ravi"].password, res.json()["temporary_password"])
        self.assertEqual(self.call("post", "/api/admin/users/asha/reset-password/", ADMIN).status_code, 400)

    def test_revoke_access_keeps_last_workspace_admin(self):
        ravi = User.objects.create(username="ravi")
        ws = Workspace.objects.create(name="W")
        m = WorkspaceMember.objects.create(workspace=ws, user=ravi, role="admin")
        self.assertEqual(self.call("delete", f"/api/admin/users/ravi/access/workspace/{m.id}/", ADMIN).status_code, 400)
        m.role = "editor"
        m.save()
        self.assertEqual(self.call("delete", f"/api/admin/users/ravi/access/workspace/{m.id}/", ADMIN).status_code, 204)
        self.assertFalse(WorkspaceMember.objects.filter(id=m.id).exists())

    def test_detail_lists_access(self):
        ravi = User.objects.create(username="ravi")
        ws = Workspace.objects.create(name="W")
        WorkspaceMember.objects.create(workspace=ws, user=ravi, role="editor")
        body = self.call("get", "/api/admin/users/ravi/", ADMIN).json()
        self.assertEqual(body["access"][0]["name"], "W")

    # ---------- own password ----------

    def test_change_own_password(self):
        url = "/api/me/password/"
        wrong = self.call("post", url, EDITOR, {"current_password": "nope", "new_password": "new-password-123"})
        self.assertEqual(wrong.status_code, 400)
        short = self.call("post", url, EDITOR, {"current_password": "old-password-123", "new_password": "short"})
        self.assertEqual(short.status_code, 400)
        numeric = self.call("post", url, EDITOR, {"current_password": "old-password-123", "new_password": "123456789012"})
        self.assertEqual(numeric.status_code, 400)
        similar = self.call("post", url, EDITOR, {"current_password": "old-password-123", "new_password": "ravi@example.co"})
        self.assertEqual(similar.status_code, 400)
        ok = self.call("post", url, EDITOR, {"current_password": "old-password-123", "new_password": "new-password-123"})
        self.assertEqual(ok.status_code, 204)
        self.assertEqual(FakeDirectory.users["ravi"].password, "new-password-123")

    def test_wrong_current_password_is_rate_limited(self):
        url = "/api/me/password/"
        for _ in range(5):
            self.call("post", url, EDITOR, {"current_password": "nope", "new_password": "new-password-123"})
        res = self.call("post", url, EDITOR, {"current_password": "old-password-123", "new_password": "new-password-123"})
        self.assertEqual(res.status_code, 429)
        self.assertLessEqual(AuditEntry.objects.filter(target="ravi", action="password.wrong").count(), 1)

    @override_settings(LDAP_URL="ldap://example.invalid", LDAP_BIND_DN="cn=admin", LDAP_BIND_PASSWORD="pw")
    def test_ldap_check_password_rejects_empty_and_unbinds_on_error(self):
        directory = LdapDirectory()
        with mock.patch("accounts.directory.Connection") as conn_cls:
            self.assertFalse(directory.check_password("ravi", ""))
            conn_cls.assert_not_called()

            conn = conn_cls.return_value
            conn.bind.side_effect = LDAPException("boom")
            with self.assertRaises(DirectoryUnavailable):
                directory.check_password("ravi", "secret-password")
            conn.unbind.assert_called_once()


class RolesConstantTests(APITestCase):
    def test_roles(self):
        self.assertEqual(ROLES, ("admin", "editor", "viewer", "beta"))
