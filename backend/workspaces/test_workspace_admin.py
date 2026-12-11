from accounts.models import AuditEntry

from .models import Collection, Workspace
from .test_api import ApiTestBase


class WorkspaceRenameDeleteTests(ApiTestBase):
    def test_admin_renames_and_it_is_audited(self):
        url = f"/api/workspaces/{self.workspace.id}/"
        response = self.patch(url, self.owner, {"name": "Renamed"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(Workspace.objects.get(pk=self.workspace.pk).name, "Renamed")
        self.assertTrue(AuditEntry.objects.filter(action="workspace.rename", target="Renamed").exists())

    def test_blank_name_is_refused(self):
        response = self.patch(f"/api/workspaces/{self.workspace.id}/", self.owner, {"name": "  "})
        self.assertEqual(response.status_code, 400)

    def test_editor_cannot_rename_or_delete(self):
        url = f"/api/workspaces/{self.workspace.id}/"
        self.assertEqual(self.patch(url, self.editor, {"name": "Nope"}).status_code, 403)
        self.assertEqual(self.delete(url, self.editor).status_code, 403)
        self.assertTrue(Workspace.objects.filter(pk=self.workspace.pk).exists())

    def test_admin_deletes_with_everything_inside_and_it_is_audited(self):
        response = self.delete(f"/api/workspaces/{self.workspace.id}/", self.owner)
        self.assertEqual(response.status_code, 204)
        self.assertFalse(Workspace.objects.filter(pk=self.workspace.pk).exists())
        self.assertFalse(Collection.objects.filter(pk=self.collection.pk).exists())
        self.assertTrue(AuditEntry.objects.filter(action="workspace.delete").exists())
