"""Beta testers: outside people (for example app-store reviewers) who work only in workspaces of
their own and never see the company's workspaces, public workspaces or people."""

from django.contrib.auth import get_user_model
from django.test import override_settings

from accounts.test_admin_api import FakeDirectory, seed

from .models import Collection, Environment, Role, Variable, Visibility, Workspace, WorkspaceMember
from .test_api import ApiTestBase
from .views import BETA_WORKSPACE_LIMIT

User = get_user_model()
BETA = "dakiya-beta-testers"


def beta_headers(username):
    return {"Remote-User": username, "Remote-Groups": BETA, "Remote-Email": f"{username}@example.org"}


@override_settings(DAKIYA_DIRECTORY_CLASS="accounts.test_admin_api.FakeDirectory")
class BetaTesterTests(ApiTestBase):
    def setUp(self):
        super().setUp()
        FakeDirectory.users = {}
        for name in ("owner", "editor", "viewer", "outsider"):
            seed(name)
        seed("tester", role="beta")
        seed("tester2", role="beta")
        # Both testers signed in once.
        for name in ("tester", "tester2"):
            self.client.get("/api/me/", headers=beta_headers(name))

    def call(self, method, url, data=None, user="tester"):
        kwargs = {"headers": beta_headers(user)}
        if data is not None:
            kwargs.update(data=data, format="json")
        return getattr(self.client, method)(url, **kwargs)

    def make_public(self):
        Workspace.objects.filter(pk=self.workspace.pk).update(visibility=Visibility.PUBLIC)

    # ---- identity

    def test_group_sets_flag_and_hides_other_groups(self):
        data = self.client.get(
            "/api/me/",
            headers={**beta_headers("mixed"), "Remote-Groups": f"dakiya-admins,{BETA}"},
        ).json()
        self.assertTrue(data["is_beta"])
        self.assertFalse(data["is_admin"])
        self.assertEqual(data["groups"], [BETA])
        user = User.objects.get(username="mixed")
        self.assertTrue(user.is_beta)
        self.assertFalse(user.is_staff)

    def test_leaving_the_group_clears_the_flag(self):
        self.client.get("/api/me/", headers={"Remote-User": "tester", "Remote-Groups": "dakiya-viewers"})
        self.assertFalse(User.objects.get(username="tester").is_beta)

    def test_beta_cannot_use_admin_pages_even_with_the_admin_group(self):
        headers = {**beta_headers("mixed"), "Remote-Groups": f"dakiya-admins,{BETA}"}
        self.assertEqual(self.client.get("/api/admin/users/", headers=headers).status_code, 403)
        self.assertEqual(self.client.get("/api/analytics/", headers=headers).status_code, 403)
        self.assertEqual(self.client.get("/api/admin/audit/", headers=headers).status_code, 403)

    # ---- company data stays hidden

    def test_sees_no_company_workspaces_or_collections(self):
        self.assertEqual(self.call("get", "/api/workspaces/").json(), [])
        self.assertEqual(self.call("get", "/api/collections/").json(), [])
        self.assertEqual(self.call("get", f"/api/workspaces/{self.workspace.id}/").status_code, 404)
        self.assertEqual(self.call("get", f"/api/collections/{self.collection.id}/").status_code, 404)
        self.assertEqual(self.call("get", f"/api/collections/?workspace={self.workspace.id}").json(), [])
        self.assertEqual(self.call("get", f"/api/workspace-members/?workspace={self.workspace.id}").json(), [])
        self.assertEqual(self.call("get", f"/api/workspaces/{self.workspace.id}/access/").status_code, 404)

    def test_public_company_workspace_stays_hidden_but_open_to_staff(self):
        self.make_public()
        self.assertEqual(self.call("get", "/api/workspaces/").json(), [])
        self.assertEqual(self.call("get", f"/api/collections/{self.collection.id}/").status_code, 404)
        created = self.call(
            "post", "/api/requests/", {"collection": self.collection.id, "name": "x", "method": "GET", "url": "http://x"}
        )
        self.assertIn(created.status_code, (400, 403, 404))
        # Unchanged for company users.
        self.assertEqual(self.get(f"/api/collections/{self.collection.id}/", self.outsider).status_code, 200)

    def test_cannot_write_into_a_company_workspace(self):
        url = f"/api/collections/"
        res = self.call("post", url, {"workspace": self.workspace.id, "name": "Mine"})
        self.assertIn(res.status_code, (400, 403, 404))
        self.assertFalse(Collection.objects.filter(name="Mine").exists())

    def test_people_lists_only_beta_testers(self):
        names = [p["username"] for p in self.call("get", "/api/people/").json()]
        self.assertEqual(sorted(names), ["tester", "tester2"])
        staff = [p["username"] for p in self.get("/api/people/", self.owner).json()]
        self.assertIn("tester", staff)
        self.assertIn("outsider", staff)

    # ---- their own work

    def test_can_create_and_use_own_workspace(self):
        res = self.call("post", "/api/workspaces/", {"name": "Store review"})
        self.assertEqual(res.status_code, 201, res.content)
        ws = res.json()["id"]
        self.assertEqual(res.json()["role"], "admin")
        col = self.call("post", "/api/collections/", {"workspace": ws, "name": "Smoke tests"})
        self.assertEqual(col.status_code, 201, col.content)
        req = self.call(
            "post",
            "/api/requests/",
            {"collection": col.json()["id"], "name": "Ping", "method": "GET", "url": "https://example.org"},
        )
        self.assertEqual(req.status_code, 201, req.content)
        env = self.call("post", "/api/environments/", {"workspace": ws, "name": "Test"})
        self.assertEqual(env.status_code, 201, env.content)
        var = self.call("post", "/api/variables/", {"environment": env.json()["id"], "key": "k", "value": "v"})
        self.assertEqual(var.status_code, 201, var.content)
        self.assertEqual([w["id"] for w in self.call("get", "/api/workspaces/").json()], [ws])

    def test_workspace_count_is_capped(self):
        for i in range(BETA_WORKSPACE_LIMIT):
            self.assertEqual(self.call("post", "/api/workspaces/", {"name": f"W{i}"}).status_code, 201)
        self.assertEqual(self.call("post", "/api/workspaces/", {"name": "One too many"}).status_code, 400)

    def test_cannot_make_workspaces_public(self):
        self.assertEqual(self.call("post", "/api/workspaces/", {"name": "P", "visibility": "public"}).status_code, 403)
        ws = self.call("post", "/api/workspaces/", {"name": "Mine"}).json()["id"]
        self.assertEqual(self.call("patch", f"/api/workspaces/{ws}/", {"visibility": "public"}).status_code, 403)
        res = self.call("post", "/api/workspaces/visibility/", {"ids": [ws], "visibility": "public"})
        self.assertEqual(res.status_code, 403)
        self.assertEqual(Workspace.objects.get(pk=ws).visibility, Visibility.PRIVATE)

    def test_bulk_visibility_does_not_leak_company_workspace_name(self):
        res = self.call("post", "/api/workspaces/visibility/", {"ids": [self.workspace.id], "visibility": "private"})
        self.assertEqual(res.status_code, 403)
        self.assertNotIn("Payments", res.content.decode())

    # ---- sharing

    def test_cannot_share_with_company_people(self):
        ws = self.call("post", "/api/workspaces/", {"name": "Mine"}).json()["id"]
        res = self.call("post", f"/api/workspaces/{ws}/access/", {"usernames": ["outsider"], "role": "editor"})
        self.assertEqual(res.status_code, 400)
        # A name that does not exist gets the same answer, so company usernames cannot be probed.
        res2 = self.call("post", f"/api/workspaces/{ws}/access/", {"usernames": ["nobody-here"], "role": "editor"})
        self.assertEqual(res2.status_code, 400)
        self.assertEqual(
            res.json()["usernames"][0].split(":")[0], res2.json()["usernames"][0].split(":")[0]
        )
        self.assertFalse(WorkspaceMember.objects.filter(workspace_id=ws, user=self.outsider).exists())

    def test_cannot_add_company_people_through_member_endpoints(self):
        ws = self.call("post", "/api/workspaces/", {"name": "Mine"}).json()["id"]
        res = self.call("post", "/api/workspace-members/", {"workspace": ws, "username": "outsider", "role": "viewer"})
        res_missing = self.call("post", "/api/workspace-members/", {"workspace": ws, "username": "nobody-here", "role": "viewer"})
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res_missing.status_code, 400)
        self.assertEqual(res.json()["username"][0].split("=")[0], res_missing.json()["username"][0].split("=")[0])
        col = self.call("post", "/api/collections/", {"workspace": ws, "name": "C"}).json()["id"]
        res = self.call("post", "/api/collection-members/", {"collection": col, "username": "outsider", "role": "viewer"})
        res_missing = self.call("post", "/api/collection-members/", {"collection": col, "username": "nobody-here", "role": "viewer"})
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res_missing.status_code, 400)
        self.assertEqual(res.json()["username"][0].split("=")[0], res_missing.json()["username"][0].split("=")[0])

        # Serializers also work when instantiated without request context.
        from .serializers import CollectionMemberSerializer, WorkspaceMemberSerializer

        self.assertTrue(WorkspaceMemberSerializer(data={"workspace": ws, "username": "tester2", "role": "viewer"}).is_valid())
        self.assertTrue(CollectionMemberSerializer(data={"collection": col, "username": "tester2", "role": "viewer"}).is_valid())

    def test_can_share_with_another_beta_tester(self):
        ws = self.call("post", "/api/workspaces/", {"name": "Mine"}).json()["id"]
        res = self.call("post", f"/api/workspaces/{ws}/access/", {"usernames": ["tester2"], "role": "editor"})
        self.assertEqual(res.status_code, 200, res.content)
        listed = self.call("get", "/api/workspaces/", user="tester2").json()
        self.assertEqual([w["id"] for w in listed], [ws])

    def test_company_admin_can_give_a_test_workspace(self):
        test_ws = Workspace.objects.create(name="Store test workspace", created_by=self.owner)
        WorkspaceMember.objects.create(workspace=test_ws, user=self.owner, role=Role.ADMIN)
        res = self.post(f"/api/workspaces/{test_ws.id}/access/", self.owner, {"usernames": ["tester"], "role": "editor"})
        self.assertEqual(res.status_code, 200, res.content)
        listed = {w["id"]: w for w in self.call("get", "/api/workspaces/").json()}
        self.assertEqual(listed[test_ws.id]["role"], "editor")
        self.assertNotIn(self.workspace.id, listed)

    # ---- directory

    def test_admin_can_create_a_beta_user(self):
        from accounts.test_admin_api import ADMIN

        res = self.client.post(
            "/api/admin/users/",
            {"username": "msreview", "display_name": "Store Review", "email": "review@example.org", "role": "beta"},
            format="json",
            headers=ADMIN,
        )
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual(res.json()["user"]["role"], "beta")
