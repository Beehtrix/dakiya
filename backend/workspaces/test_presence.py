from datetime import timedelta

from django.utils import timezone

from .models import WorkspacePresence
from .test_api import ApiTestBase, as_user


class PresenceTests(ApiTestBase):
    def setUp(self):
        super().setUp()
        self.url = f"/api/workspaces/{self.workspace.id}/presence/"

    def test_members_see_others_online_with_role_and_name(self):
        self.client.post(self.url, headers={**as_user("editor"), "Remote-Name": "Esha Editor"})
        self.post(self.url, self.guest, {})
        online = {p["username"]: p for p in self.post(self.url, self.owner, {}).json()}
        self.assertEqual(online["editor"], {"username": "editor", "display_name": "Esha Editor", "role": "editor"})
        self.assertEqual(online["guest"]["role"], "guest")
        self.assertNotIn("owner", online)

    def test_stale_heartbeats_are_offline_and_old_rows_pruned(self):
        self.post(self.url, self.editor, {})
        WorkspacePresence.objects.filter(user=self.editor).update(seen_at=timezone.now() - timedelta(seconds=90))
        self.assertEqual(self.get(self.url, self.owner).json(), [])
        WorkspacePresence.objects.filter(user=self.editor).update(seen_at=timezone.now() - timedelta(days=2))
        self.post(self.url, self.owner, {})
        self.assertFalse(WorkspacePresence.objects.filter(user=self.editor).exists())

    def test_leaving_removes_presence(self):
        self.post(self.url, self.editor, {})
        self.delete(self.url, self.editor)
        self.assertEqual(self.get(self.url, self.owner).json(), [])

    def test_guest_and_outsider_see_nobody(self):
        self.post(self.url, self.editor, {})
        self.assertEqual(self.post(self.url, self.guest, {}).json(), [])
        self.assertEqual(self.post(self.url, self.outsider, {}).status_code, 404)
