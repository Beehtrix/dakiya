from django.contrib.auth import get_user_model

from accounts.models import AuditEntry

from .models import Collection, Role, Visibility, Workspace, WorkspaceMember
from .test_api import ApiTestBase

User = get_user_model()


class VisibilityTests(ApiTestBase):
    def make_public(self):
        Workspace.objects.filter(pk=self.workspace.pk).update(visibility=Visibility.PUBLIC)

    def test_private_stays_hidden_from_outsiders(self):
        ids = [w["id"] for w in self.get("/api/workspaces/", self.outsider).json()]
        self.assertNotIn(self.workspace.id, ids)

    def test_public_workspace_is_listed_and_editable_by_anyone(self):
        self.make_public()
        listed = {w["id"]: w for w in self.get("/api/workspaces/", self.outsider).json()}
        self.assertEqual(listed[self.workspace.id]["role"], "editor")
        self.assertFalse(listed[self.workspace.id]["shared_only"])
        created = self.post(
            "/api/requests/",
            self.outsider,
            {"collection": self.collection.id, "name": "From outsider", "method": "GET", "url": "http://x"},
        )
        self.assertEqual(created.status_code, 201)

    def test_new_user_gets_access_without_being_added(self):
        self.make_public()
        newcomer = User.objects.create_user("newcomer", password="x" * 12)
        ids = [c["id"] for c in self.get(f"/api/collections/?workspace={self.workspace.id}", newcomer).json()]
        self.assertIn(self.collection.id, ids)

    def test_public_never_grants_admin_or_delete(self):
        self.make_public()
        response = self.delete(f"/api/workspaces/{self.workspace.id}/", self.outsider)
        self.assertEqual(response.status_code, 403)
        response = self.patch(f"/api/workspaces/{self.workspace.id}/", self.outsider, {"visibility": "private"})
        self.assertEqual(response.status_code, 403)

    def test_back_to_private_removes_access(self):
        self.make_public()
        response = self.patch(f"/api/workspaces/{self.workspace.id}/", self.owner, {"visibility": "private"})
        self.assertEqual(response.status_code, 200)
        ids = [w["id"] for w in self.get("/api/workspaces/", self.outsider).json()]
        self.assertNotIn(self.workspace.id, ids)
        self.assertEqual(self.get(f"/api/collections/{self.collection.id}/", self.outsider).status_code, 404)

    def test_member_roles_are_not_lowered_by_public(self):
        self.make_public()
        listed = {w["id"]: w for w in self.get("/api/workspaces/", self.owner).json()}
        self.assertEqual(listed[self.workspace.id]["role"], "admin")

    def test_only_admin_changes_visibility(self):
        url = f"/api/workspaces/{self.workspace.id}/"
        self.assertEqual(self.patch(url, self.editor, {"visibility": "public"}).status_code, 403)
        self.assertEqual(self.patch(url, self.owner, {"visibility": "public"}).status_code, 200)
        self.assertTrue(AuditEntry.objects.filter(action="workspace.visibility").exists())

    def test_bulk_visibility(self):
        other = Workspace.objects.create(name="Other", created_by=self.owner)
        WorkspaceMember.objects.create(workspace=other, user=self.owner, role=Role.ADMIN)
        response = self.post(
            "/api/workspaces/visibility/", self.owner, {"ids": [self.workspace.id, other.id], "visibility": "public"}
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["changed"], 2)
        self.assertEqual(Workspace.objects.filter(visibility="public").count(), 2)

    def test_bulk_is_all_or_nothing_and_needs_admin_everywhere(self):
        other = Workspace.objects.create(name="SecretOther")  # owner is not a member
        response = self.post(
            "/api/workspaces/visibility/", self.owner, {"ids": [self.workspace.id, other.id], "visibility": "public"}
        )
        self.assertEqual(response.status_code, 403)
        self.assertNotIn("SecretOther", response.content.decode())
        self.assertEqual(Workspace.objects.filter(visibility="public").count(), 0)

    def test_bulk_rejects_bad_input(self):
        for body in (
            {"ids": [], "visibility": "public"},
            {"ids": [self.workspace.id], "visibility": "x"},
            {"ids": ["a"], "visibility": "public"},
            {"ids": [True], "visibility": "public"},
            {"ids": [False], "visibility": "public"},
        ):
            self.assertEqual(self.post("/api/workspaces/visibility/", self.owner, body).status_code, 400)
