from django.contrib.auth import get_user_model
from django.test import TestCase

from . import permissions
from .models import Collection, CollectionMember, Role, Workspace, WorkspaceMember

User = get_user_model()


class RoleRulesTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = User.objects.create_user("owner", password="x" * 12)
        cls.editor = User.objects.create_user("editor", password="x" * 12)
        cls.viewer = User.objects.create_user("viewer", password="x" * 12)
        cls.guest = User.objects.create_user("guest", password="x" * 12)  # collection share only
        cls.outsider = User.objects.create_user("outsider", password="x" * 12)

        cls.workspace = Workspace.objects.create(name="Payments", created_by=cls.owner)
        WorkspaceMember.objects.create(workspace=cls.workspace, user=cls.owner, role=Role.ADMIN)
        WorkspaceMember.objects.create(workspace=cls.workspace, user=cls.editor, role=Role.EDITOR)
        WorkspaceMember.objects.create(workspace=cls.workspace, user=cls.viewer, role=Role.VIEWER)

        cls.collection = Collection.objects.create(workspace=cls.workspace, name="Gateway")
        CollectionMember.objects.create(collection=cls.collection, user=cls.guest, role=Role.EDITOR)

    def test_workspace_admin_manages_collection(self):
        self.assertTrue(permissions.can_manage_collection(self.owner, self.collection))

    def test_workspace_editor_edits_but_cannot_manage(self):
        self.assertTrue(permissions.can_edit_collection(self.editor, self.collection))
        self.assertFalse(permissions.can_manage_collection(self.editor, self.collection))

    def test_workspace_viewer_reads_only(self):
        self.assertTrue(permissions.can_view_collection(self.viewer, self.collection))
        self.assertFalse(permissions.can_edit_collection(self.viewer, self.collection))

    def test_collection_share_grants_access_without_workspace_membership(self):
        self.assertTrue(permissions.can_edit_collection(self.guest, self.collection))
        self.assertFalse(permissions.can_view_workspace(self.guest, self.workspace.id))

    def test_outsider_has_no_access(self):
        self.assertFalse(permissions.can_view_collection(self.outsider, self.collection))
        self.assertFalse(permissions.can_view_workspace(self.outsider, self.workspace.id))

    def test_anonymous_user_has_no_access(self):
        from django.contrib.auth.models import AnonymousUser

        self.assertIsNone(permissions.collection_role(AnonymousUser(), self.collection))

    def test_higher_direct_share_overrides_lower_workspace_role(self):
        CollectionMember.objects.create(collection=self.collection, user=self.viewer, role=Role.ADMIN)
        self.assertTrue(permissions.can_manage_collection(self.viewer, self.collection))
