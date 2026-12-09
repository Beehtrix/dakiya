from django.test import override_settings

from accounts.models import AuditEntry
from accounts.test_admin_api import FakeDirectory, seed

from .models import CollectionMember, Role, WorkspaceMember
from .test_api import ApiTestBase


@override_settings(FIBERLINE_DIRECTORY_CLASS="accounts.test_admin_api.FakeDirectory")
class SharingTests(ApiTestBase):
    def setUp(self):
        super().setUp()
        FakeDirectory.users = {}
        for name in ("owner", "editor", "viewer", "guest", "outsider", "newbie"):
            seed(name)
        seed("gone", active=False)
        self.ws_url = f"/api/workspaces/{self.workspace.id}/access/"
        self.col_url = f"/api/collections/{self.collection.id}/access/"

    def role_of(self, username):
        return WorkspaceMember.objects.filter(workspace=self.workspace, user__username=username).values_list(
            "role", flat=True
        ).first()

    def test_people_lists_active_directory_users(self):
        res = self.get("/api/people/", self.viewer)
        names = [p["username"] for p in res.json()]
        self.assertIn("newbie", names)
        self.assertNotIn("gone", names)

    def test_admin_shares_with_several_people_including_one_who_never_signed_in(self):
        res = self.post(self.ws_url, self.owner, {"usernames": ["outsider", "newbie"], "role": "editor"})
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual((self.role_of("outsider"), self.role_of("newbie")), ("editor", "editor"))
        self.assertEqual(AuditEntry.objects.filter(action="share.workspace").count(), 2)

    def test_editor_can_add_and_raise_up_to_editor(self):
        self.assertEqual(self.post(self.ws_url, self.editor, {"usernames": ["outsider"], "role": "viewer"}).status_code, 200)
        self.assertEqual(self.post(self.ws_url, self.editor, {"usernames": ["outsider"], "role": "editor"}).status_code, 200)
        self.assertEqual(self.role_of("outsider"), "editor")

    def test_editor_cannot_grant_admin_lower_or_remove(self):
        for body in (
            {"usernames": ["outsider"], "role": "admin"},
            {"usernames": ["viewer"], "role": "remove"},
            {"usernames": ["owner"], "role": "viewer"},
        ):
            self.assertEqual(self.post(self.ws_url, self.editor, body).status_code, 403, body)
        self.assertEqual(self.role_of("owner"), "admin")

    def test_batch_is_all_or_nothing(self):
        res = self.post(self.ws_url, self.editor, {"usernames": ["outsider", "owner"], "role": "viewer"})
        self.assertEqual(res.status_code, 403)
        self.assertIsNone(self.role_of("outsider"))

    def test_viewer_cannot_share(self):
        self.assertEqual(self.post(self.ws_url, self.viewer, {"usernames": ["outsider"], "role": "viewer"}).status_code, 403)

    def test_unknown_or_disabled_users_are_refused(self):
        res = self.post(self.ws_url, self.owner, {"usernames": ["nobody", "gone"], "role": "viewer"})
        self.assertEqual(res.status_code, 400)
        self.assertIn("gone", str(res.json()))

    def test_last_admin_is_kept(self):
        res = self.post(self.ws_url, self.owner, {"usernames": ["owner"], "role": "editor"})
        self.assertEqual(res.status_code, 400)
        self.assertEqual(self.role_of("owner"), "admin")

    def test_admin_removes_access(self):
        res = self.post(self.ws_url, self.owner, {"usernames": ["viewer", "editor"], "role": "remove"})
        self.assertEqual(res.status_code, 200)
        self.assertEqual([r["username"] for r in res.json()], ["owner"])

    def test_collection_access_shows_inherited_roles(self):
        rows = {r["username"]: r for r in self.get(self.col_url, self.editor).json()}
        self.assertEqual(rows["editor"]["inherited"], "editor")
        self.assertEqual(rows["guest"]["role"], "viewer")

    def test_workspace_editor_shares_a_collection(self):
        res = self.post(self.col_url, self.editor, {"usernames": ["outsider"], "role": "editor"})
        self.assertEqual(res.status_code, 200, res.content)
        self.assertTrue(CollectionMember.objects.filter(collection=self.collection, user__username="outsider",
                                                        role=Role.EDITOR).exists())
        self.assertEqual(self.post(self.col_url, self.editor, {"usernames": ["guest"], "role": "remove"}).status_code, 403)

    def test_collection_guest_viewer_cannot_share(self):
        self.assertEqual(self.post(self.col_url, self.guest, {"usernames": ["outsider"], "role": "viewer"}).status_code, 403)

    def test_outsider_cannot_see_access(self):
        self.assertEqual(self.get(self.ws_url, self.outsider).status_code, 404)
        self.assertEqual(self.get(self.col_url, self.outsider).status_code, 404)
