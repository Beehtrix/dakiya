from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from .models import (
    ApiRequest,
    Collection,
    CollectionMember,
    Environment,
    Folder,
    Role,
    Variable,
    Workspace,
    WorkspaceMember,
)

User = get_user_model()


def as_user(username, groups=""):
    """Headers as Caddy would send them after Authelia's forward-auth."""
    return {"Remote-User": username, "Remote-Groups": groups, "Remote-Email": f"{username}@example.com"}


class ApiTestBase(APITestCase):
    def setUp(self):
        self.owner = User.objects.create_user("owner", password="x" * 12)
        self.editor = User.objects.create_user("editor", password="x" * 12)
        self.viewer = User.objects.create_user("viewer", password="x" * 12)
        self.guest = User.objects.create_user("guest", password="x" * 12)
        self.outsider = User.objects.create_user("outsider", password="x" * 12)

        self.workspace = Workspace.objects.create(name="Payments", created_by=self.owner)
        WorkspaceMember.objects.create(workspace=self.workspace, user=self.owner, role=Role.ADMIN)
        WorkspaceMember.objects.create(workspace=self.workspace, user=self.editor, role=Role.EDITOR)
        WorkspaceMember.objects.create(workspace=self.workspace, user=self.viewer, role=Role.VIEWER)

        self.collection = Collection.objects.create(workspace=self.workspace, name="Gateway", created_by=self.owner)
        self.other_collection = Collection.objects.create(workspace=self.workspace, name="Ledger")
        CollectionMember.objects.create(collection=self.collection, user=self.guest, role=Role.VIEWER)

    def get(self, url, user):
        return self.client.get(url, headers=as_user(user.username))

    def post(self, url, user, data):
        return self.client.post(url, data, format="json", headers=as_user(user.username))

    def patch(self, url, user, data):
        return self.client.patch(url, data, format="json", headers=as_user(user.username))

    def delete(self, url, user):
        return self.client.delete(url, headers=as_user(user.username))


class AuthTests(ApiTestBase):
    def test_request_without_identity_is_rejected(self):
        response = self.client.get("/api/workspaces/")
        self.assertIn(response.status_code, (401, 403))

    def test_header_auth_creates_user_and_sets_admin_flag(self):
        response = self.client.get(
            "/api/me/", headers=as_user("newcomer", groups="dakiya-admins,dakiya-editors")
        )
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["username"], "newcomer")
        self.assertTrue(data["is_admin"])
        self.assertTrue(User.objects.get(username="newcomer").is_staff)

    def test_disabled_account_is_rejected(self):
        self.owner.is_active = False
        self.owner.save()
        response = self.get("/api/workspaces/", self.owner)
        self.assertEqual(response.status_code, 401)


class WorkspaceTests(ApiTestBase):
    def test_creator_becomes_admin(self):
        response = self.post("/api/workspaces/", self.outsider, {"name": "Mine"})
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["role"], "admin")

    def test_outsider_cannot_see_workspace(self):
        self.assertEqual(self.get(f"/api/workspaces/{self.workspace.id}/", self.outsider).status_code, 404)
        names = [w["name"] for w in self.get("/api/workspaces/", self.outsider).json()]
        self.assertNotIn("Payments", names)

    def test_editor_cannot_rename_workspace(self):
        response = self.patch(f"/api/workspaces/{self.workspace.id}/", self.editor, {"name": "Hacked"})
        self.assertEqual(response.status_code, 403)

    def test_admin_can_rename_workspace(self):
        response = self.patch(f"/api/workspaces/{self.workspace.id}/", self.owner, {"name": "Payments v2"})
        self.assertEqual(response.status_code, 200)

    def test_last_admin_cannot_be_demoted(self):
        membership = WorkspaceMember.objects.get(workspace=self.workspace, user=self.owner)
        response = self.patch(f"/api/workspace-members/{membership.id}/", self.owner, {"role": "viewer"})
        self.assertEqual(response.status_code, 400)

    def test_admin_can_add_member_and_duplicate_is_rejected(self):
        url = "/api/workspace-members/"
        ok = self.post(url, self.owner, {"workspace": self.workspace.id, "username": "outsider", "role": "viewer"})
        self.assertEqual(ok.status_code, 201)
        dup = self.post(url, self.owner, {"workspace": self.workspace.id, "username": "outsider", "role": "editor"})
        self.assertEqual(dup.status_code, 400)

    def test_workspace_membership_cannot_move_across_workspaces(self):
        other_ws = Workspace.objects.create(name="Other", created_by=self.owner)
        WorkspaceMember.objects.create(workspace=other_ws, user=self.owner, role=Role.ADMIN)
        membership = WorkspaceMember.objects.get(workspace=self.workspace, user=self.viewer)
        res = self.patch(f"/api/workspace-members/{membership.id}/", self.owner, {"workspace": other_ws.id})
        self.assertEqual(res.status_code, 400)
        membership.refresh_from_db()
        self.assertEqual(membership.workspace_id, self.workspace.id)

        # Viewer also cannot move their own membership or change their role.
        res_viewer = self.patch(f"/api/workspace-members/{membership.id}/", self.viewer, {"workspace": other_ws.id})
        self.assertIn(res_viewer.status_code, (400, 403))
        membership.refresh_from_db()
        self.assertEqual(membership.workspace_id, self.workspace.id)


class CollectionTests(ApiTestBase):
    def test_editor_creates_collection_viewer_cannot(self):
        url = "/api/collections/"
        self.assertEqual(
            self.post(url, self.editor, {"workspace": self.workspace.id, "name": "New"}).status_code, 201
        )
        self.assertEqual(
            self.post(url, self.viewer, {"workspace": self.workspace.id, "name": "Nope"}).status_code, 403
        )

    def test_guest_sees_only_shared_collection(self):
        names = [c["name"] for c in self.get("/api/collections/", self.guest).json()]
        self.assertEqual(names, ["Gateway"])
        self.assertEqual(self.get(f"/api/collections/{self.other_collection.id}/", self.guest).status_code, 404)

    def test_guest_sees_workspace_name_but_not_its_members_or_environments(self):
        listed = {w["id"]: w for w in self.get("/api/workspaces/", self.guest).json()}
        self.assertEqual(listed[self.workspace.id]["shared_only"], True)
        self.assertIsNone(listed[self.workspace.id]["role"])
        self.assertEqual(self.get(f"/api/workspaces/{self.workspace.id}/access/", self.guest).status_code, 404)
        self.assertEqual(self.get(f"/api/workspace-members/?workspace={self.workspace.id}", self.guest).json(), [])
        self.assertEqual(self.get(f"/api/environments/?workspace={self.workspace.id}", self.guest).json(), [])
        self.assertEqual(self.patch(f"/api/workspaces/{self.workspace.id}/", self.guest, {"name": "X"}).status_code, 403)
        self.assertEqual(
            self.post("/api/collections/", self.guest, {"workspace": self.workspace.id, "name": "X"}).status_code, 403
        )
        self.assertEqual(self.get("/api/workspaces/", self.outsider).json(), [])
        self.assertFalse(self.get("/api/workspaces/", self.viewer).json()[0]["shared_only"])

    def test_viewer_cannot_rename_collection(self):
        response = self.patch(f"/api/collections/{self.collection.id}/", self.viewer, {"name": "X"})
        self.assertEqual(response.status_code, 403)

    def test_collection_share_admin_can_manage_and_share(self):
        CollectionMember.objects.filter(collection=self.collection, user=self.guest).update(role=Role.ADMIN)
        response = self.post(
            "/api/collection-members/",
            self.guest,
            {"collection": self.collection.id, "username": "outsider", "role": "viewer"},
        )
        self.assertEqual(response.status_code, 201)

    def test_collection_membership_cannot_move_across_collections(self):
        share = CollectionMember.objects.get(collection=self.collection, user=self.guest)
        res = self.patch(
            f"/api/collection-members/{share.id}/", self.owner, {"collection": self.other_collection.id}
        )
        self.assertEqual(res.status_code, 400)
        share.refresh_from_db()
        self.assertEqual(share.collection_id, self.collection.id)

        # Guest viewer cannot move the share either.
        res_guest = self.patch(
            f"/api/collection-members/{share.id}/", self.guest, {"collection": self.other_collection.id}
        )
        self.assertIn(res_guest.status_code, (400, 403))
        share.refresh_from_db()
        self.assertEqual(share.collection_id, self.collection.id)


class RequestAndFolderTests(ApiTestBase):
    def setUp(self):
        super().setUp()
        self.folder = Folder.objects.create(collection=self.collection, name="Orders")
        self.other_folder = Folder.objects.create(collection=self.other_collection, name="Other")

    def test_all_methods_and_body_types_are_accepted(self):
        for method in ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]:
            response = self.post(
                "/api/requests/",
                self.editor,
                {
                    "collection": self.collection.id,
                    "name": f"{method} test",
                    "method": method,
                    "url": "https://api.example.com/x",
                    "params": [{"key": "page", "value": "1", "enabled": True}],
                    "headers": [{"key": "Accept", "value": "application/json"}],
                    "body_type": "raw",
                    "body_raw": "{}",
                },
            )
            self.assertEqual(response.status_code, 201, response.content)

    def test_form_data_file_rows(self):
        def create(fields):
            return self.post(
                "/api/requests/",
                self.editor,
                {"collection": self.collection.id, "name": "Upload", "url": "https://x", "body_type": "form-data",
                 "body_fields": fields},
            )

        ok = create([
            {"key": "note", "value": "hi", "enabled": True, "type": "text"},
            {"key": "file", "value": "", "enabled": True, "type": "file", "src": "C:\\data\\a.png"},
        ])
        self.assertEqual(ok.status_code, 201, ok.content)
        self.assertEqual(ok.json()["body_fields"][1]["src"], "C:\\data\\a.png")
        self.assertEqual(create([{"key": "f", "value": "", "type": "folder"}]).status_code, 400)
        self.assertEqual(create([{"key": "f", "value": "", "type": "text", "src": "C:\\a"}]).status_code, 400)
        self.assertEqual(create([{"key": "f", "value": "", "type": "file", "src": "x" * 1025}]).status_code, 400)
        response = self.post(
            "/api/requests/",
            self.editor,
            {"collection": self.collection.id, "name": "H", "url": "https://x",
             "headers": [{"key": "a", "value": "b", "type": "file"}]},
        )
        self.assertEqual(response.status_code, 400)

    def test_binary_body_keeps_one_file_row(self):
        response = self.post(
            "/api/requests/",
            self.editor,
            {"collection": self.collection.id, "name": "Bin", "url": "https://x", "body_type": "binary",
             "body_fields": [{"key": "file", "value": "", "enabled": True, "type": "file", "src": "C:\\data\\a.bin"}]},
        )
        self.assertEqual(response.status_code, 201, response.content)
        body = response.json()
        self.assertEqual(body["body_type"], "binary")
        self.assertEqual(body["body_fields"][0]["src"], "C:\\data\\a.bin")

    def test_new_request_with_blank_url_is_accepted(self):
        response = self.post(
            "/api/requests/",
            self.editor,
            {"collection": self.collection.id, "folder": self.folder.id, "name": "New Request", "url": ""},
        )
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(response.json()["url"], "")

    def test_invalid_method_is_rejected(self):
        response = self.post(
            "/api/requests/",
            self.editor,
            {"collection": self.collection.id, "name": "x", "method": "FETCH", "url": "https://a"},
        )
        self.assertEqual(response.status_code, 400)

    def test_folder_must_belong_to_same_collection(self):
        response = self.post(
            "/api/requests/",
            self.editor,
            {
                "collection": self.collection.id,
                "folder": self.other_folder.id,
                "name": "x",
                "method": "GET",
                "url": "https://a",
            },
        )
        self.assertEqual(response.status_code, 400)

    def test_malformed_params_are_rejected(self):
        response = self.post(
            "/api/requests/",
            self.editor,
            {"collection": self.collection.id, "name": "x", "url": "https://a", "params": "page=1"},
        )
        self.assertEqual(response.status_code, 400)

    def test_viewer_can_read_but_not_write(self):
        self.assertEqual(self.get("/api/folders/", self.viewer).status_code, 200)
        response = self.post(
            "/api/folders/", self.viewer, {"collection": self.collection.id, "name": "Nope"}
        )
        self.assertEqual(response.status_code, 403)

    def test_outsider_cannot_list_requests_of_collection(self):
        self.assertEqual(self.get("/api/folders/", self.outsider).json(), [])

    def test_auth_config_must_be_an_object(self):
        for bad in ("fl1:forged", ["token"], 123, True):
            res = self.post(
                "/api/requests/",
                self.editor,
                {"collection": self.collection.id, "name": "BadAuth", "url": "https://a", "auth_config": bad},
            )
            self.assertEqual(res.status_code, 400, bad)

    def test_auth_config_masked_for_viewers_and_guests_only(self):
        bearer = ApiRequest.objects.create(
            collection=self.collection, name="Bearer", url="https://a",
            auth_type="bearer", auth_config={"token": "tok-secret"},
        )
        basic = ApiRequest.objects.create(
            collection=self.collection, name="Basic", url="https://a",
            auth_type="basic", auth_config={"username": "alice", "password": "pw-secret"},
        )
        for user in (self.viewer, self.guest):
            b_data = self.get(f"/api/requests/{bearer.id}/", user).json()
            self.assertEqual(b_data["auth_config"], {"token": "********"})
            u_data = self.get(f"/api/requests/{basic.id}/", user).json()
            self.assertEqual(u_data["auth_config"], {"username": "alice", "password": "********"})

        # Editors still receive real credentials.
        self.assertEqual(self.get(f"/api/requests/{bearer.id}/", self.editor).json()["auth_config"], {"token": "tok-secret"})
        self.assertEqual(
            self.get(f"/api/requests/{basic.id}/", self.editor).json()["auth_config"],
            {"username": "alice", "password": "pw-secret"},
        )


class FolderNestingTests(ApiTestBase):
    def setUp(self):
        super().setUp()
        self.top = Folder.objects.create(collection=self.collection, name="Top")
        self.child = Folder.objects.create(collection=self.collection, name="Child", parent=self.top)

    def test_folder_can_be_nested_and_moved_to_root(self):
        grandchild = self.post(
            "/api/folders/", self.editor, {"collection": self.collection.id, "parent": self.child.id, "name": "Deep"}
        )
        self.assertEqual(grandchild.status_code, 201, grandchild.content)
        moved = self.patch(f"/api/folders/{grandchild.json()['id']}/", self.editor, {"parent": None})
        self.assertEqual(moved.status_code, 200, moved.content)
        self.assertIsNone(moved.json()["parent"])

    def test_folder_cannot_go_inside_itself_or_its_child(self):
        self.assertEqual(self.patch(f"/api/folders/{self.top.id}/", self.editor, {"parent": self.top.id}).status_code, 400)
        self.assertEqual(self.patch(f"/api/folders/{self.top.id}/", self.editor, {"parent": self.child.id}).status_code, 400)

    def test_folder_cannot_change_collection(self):
        response = self.patch(f"/api/folders/{self.top.id}/", self.editor, {"collection": self.other_collection.id})
        self.assertEqual(response.status_code, 400)


class SavedResponseTests(ApiTestBase):
    def setUp(self):
        super().setUp()
        self.req = ApiRequest.objects.create(collection=self.collection, name="Ping", url="https://a/ping")
        self.payload = {
            "request": self.req.id,
            "name": "200 OK",
            "request_snapshot": {"method": "GET", "url": "https://a/ping", "params": [], "auth_type": "bearer"},
            "status": 200,
            "status_text": "OK",
            "headers": [{"key": "Content-Type", "value": "application/json"}],
            "body": '{"ok": true}',
            "duration_ms": 12,
            "size_bytes": 12,
        }

    def test_editor_saves_and_guest_reads(self):
        created = self.post("/api/saved-responses/", self.editor, self.payload)
        self.assertEqual(created.status_code, 201, created.content)
        listed = self.get(f"/api/saved-responses/?collection={self.collection.id}", self.guest).json()
        self.assertEqual([r["name"] for r in listed], ["200 OK"])
        self.assertNotIn("body", listed[0])
        full = self.get(f"/api/saved-responses/{created.json()['id']}/", self.guest).json()
        self.assertEqual(full["body"], '{"ok": true}')
        self.assertEqual(full["request_snapshot"]["auth_type"], "bearer")

    def test_viewer_cannot_save_and_outsider_cannot_see(self):
        self.assertEqual(self.post("/api/saved-responses/", self.viewer, self.payload).status_code, 403)
        self.post("/api/saved-responses/", self.editor, self.payload)
        self.assertEqual(self.get("/api/saved-responses/", self.outsider).json(), [])

    def test_snapshot_never_stores_credentials(self):
        self.payload["request_snapshot"]["auth_config"] = {"token": "secret"}
        self.assertEqual(self.post("/api/saved-responses/", self.editor, self.payload).status_code, 400)

    def test_deleting_request_deletes_saved_responses(self):
        self.post("/api/saved-responses/", self.editor, self.payload)
        self.delete(f"/api/requests/{self.req.id}/", self.editor)
        self.assertEqual(self.get("/api/saved-responses/", self.editor).json(), [])


class EnvironmentAndVariableTests(ApiTestBase):
    def setUp(self):
        super().setUp()
        self.env = Environment.objects.create(workspace=self.workspace, name="staging")

    def test_environment_names_are_unique_per_workspace(self):
        response = self.post(
            "/api/environments/", self.editor, {"workspace": self.workspace.id, "name": "staging"}
        )
        self.assertEqual(response.status_code, 400)

    def test_variable_needs_exactly_one_scope(self):
        both = self.post(
            "/api/variables/",
            self.editor,
            {"environment": self.env.id, "collection": self.collection.id, "key": "base", "value": "x"},
        )
        self.assertEqual(both.status_code, 400)
        neither = self.post("/api/variables/", self.editor, {"key": "base", "value": "x"})
        self.assertEqual(neither.status_code, 400)

    def test_editor_gets_real_secret_value_and_mask_resubmit_keeps_it(self):
        created = self.post(
            "/api/variables/",
            self.editor,
            {"environment": self.env.id, "key": "token", "value": "s3cret", "is_secret": True},
        )
        self.assertEqual(created.status_code, 201)
        self.assertEqual(created.json()["value"], "s3cret")

        var_id = created.json()["id"]
        self.patch(f"/api/variables/{var_id}/", self.editor, {"value": "********"})
        self.assertEqual(Variable.objects.get(pk=var_id).value, "s3cret")

    def test_viewer_sees_masked_environment_secret(self):
        Variable.objects.create(environment=self.env, key="token", value="s3cret", is_secret=True)
        Variable.objects.create(environment=self.env, key="base", value="https://x", is_secret=False)
        viewer_rows = {v["key"]: v["value"] for v in self.get(f"/api/variables/?environment={self.env.id}", self.viewer).json()}
        self.assertEqual(viewer_rows, {"token": "********", "base": "https://x"})

        editor_rows = {v["key"]: v["value"] for v in self.get(f"/api/variables/?environment={self.env.id}", self.editor).json()}
        self.assertEqual(editor_rows["token"], "s3cret")

    def test_collection_viewer_sees_masked_collection_secret(self):
        Variable.objects.create(collection=self.collection, key="api_key", value="k-123", is_secret=True)
        rows = self.get(f"/api/variables/?collection={self.collection.id}", self.guest).json()
        self.assertEqual(rows[0]["value"], "********")

    def test_viewer_cannot_change_environment_variables(self):
        response = self.post(
            "/api/variables/",
            self.viewer,
            {"environment": self.env.id, "key": "base", "value": "x"},
        )
        self.assertEqual(response.status_code, 403)

    def test_guest_sees_collection_variables_only(self):
        Variable.objects.create(collection=self.collection, key="host", value="a")
        Variable.objects.create(collection=self.other_collection, key="host", value="b")
        values = [v["value"] for v in self.get("/api/variables/", self.guest).json()]
        self.assertEqual(values, ["a"])
