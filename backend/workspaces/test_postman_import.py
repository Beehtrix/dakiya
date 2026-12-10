import json
import tempfile
from pathlib import Path

from django.contrib.auth import get_user_model
from django.test import TestCase

from .models import ApiRequest, Collection, Environment, Folder, Role, Variable, Workspace, WorkspaceMember
from .postman_import import import_directory

User = get_user_model()

COLLECTION = {
    "info": {
        "_postman_id": "col-1",
        "name": "Gateway",
        "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    },
    "auth": {"type": "bearer", "bearer": [{"key": "token", "value": "{{token}}"}]},
    "variable": [{"key": "base", "value": "https://x.test"}, {"key": "old", "value": "1", "disabled": True}],
    "item": [
        {
            "name": "Users",
            "event": [{"listen": "test"}],
            "item": [
                {
                    "name": "Create",
                    "request": {
                        "method": "POST",
                        "header": [{"key": "X-A", "value": "1"}],
                        "url": {
                            "raw": "{{base}}/users?a=1&b=2",
                            "query": [{"key": "a", "value": "1"}, {"key": "b", "value": "2", "disabled": True}],
                        },
                        "body": {"mode": "raw", "raw": "<a/>", "options": {"raw": {"language": "xml"}}},
                    },
                    "response": [
                        {"name": "ok", "code": 201, "status": "Created", "header": [{"key": "A", "value": "b"}], "body": "{}"}
                    ],
                },
                {
                    "name": "Upload",
                    "request": {
                        "method": "POST",
                        "url": "{{base}}/up",
                        "auth": {"type": "noauth"},
                        "body": {
                            "mode": "formdata",
                            "formdata": [
                                {"key": "f", "type": "file", "src": "C:/x.png"},
                                {"key": "t", "value": "v", "type": "text"},
                            ],
                        },
                    },
                },
            ],
        },
        {
            "name": "Keyed",
            "request": {
                "method": "GET",
                "url": "{{base}}/k",
                "auth": {
                    "type": "apikey",
                    "apikey": [
                        {"key": "key", "value": "X-Key"},
                        {"key": "value", "value": "s"},
                        {"key": "in", "value": "header"},
                    ],
                },
            },
        },
        {"name": "OAuth", "request": {"method": "GET", "url": "{{base}}/o", "auth": {"type": "oauth2"}}},
        {"name": "Odd", "request": {"method": "PROPFIND", "url": "{{base}}/p"}},
    ],
}
ENVIRONMENT = {
    "id": "env-1",
    "name": "Prod",
    "values": [
        {"key": "token", "value": "abc", "type": "secret", "enabled": True},
        {"key": "empty", "value": "", "type": "secret", "enabled": True},
        {"key": "off", "value": "1", "type": "default", "enabled": False},
    ],
}


def write_dump(root: Path):
    folder = root / "payments-abc"
    (folder / "collections").mkdir(parents=True)
    (folder / "environments").mkdir()
    (folder / "workspace.json").write_text(json.dumps({"id": "ws-1", "name": "Payments"}))
    (folder / "collections" / "col-1.json").write_text(json.dumps(COLLECTION))
    (folder / "environments" / "env-1.json").write_text(json.dumps(ENVIRONMENT))


class PostmanImportTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("importer", password="x" * 12)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        write_dump(self.root)

    def run_import(self, dry_run=False):
        return import_directory(self.root, self.user, dry_run=dry_run)

    def test_imports_structure_and_maps_fields(self):
        report = self.run_import()
        workspace = Workspace.objects.get(import_source_id="ws-1")
        self.assertEqual(workspace.name, "Payments")
        self.assertEqual(WorkspaceMember.objects.get(workspace=workspace).role, Role.ADMIN)
        collection = Collection.objects.get(workspace=workspace)
        self.assertEqual(Folder.objects.filter(collection=collection).count(), 1)

        create = ApiRequest.objects.get(name="Create")
        self.assertEqual(create.url, "{{base}}/users")
        self.assertEqual([(p["key"], p["enabled"]) for p in create.params], [("a", True), ("b", False)])
        self.assertEqual(create.auth_type, "bearer")  # inherited from the collection
        self.assertEqual(create.auth_config, {"token": "{{token}}"})
        self.assertIn({"key": "Content-Type", "value": "application/xml", "enabled": True}, create.headers)
        self.assertEqual(create.saved_responses.get().status, 201)

        upload = ApiRequest.objects.get(name="Upload")
        self.assertEqual(upload.auth_type, "none")  # explicit noauth beats inheritance
        self.assertEqual(upload.body_fields[0]["src"], "")  # a path from another computer is never kept

        keyed = ApiRequest.objects.get(name="Keyed")
        self.assertEqual(keyed.auth_type, "none")
        self.assertIn("X-Key", [h["key"] for h in keyed.headers])

        self.assertEqual(ApiRequest.objects.get(name="OAuth").auth_type, "none")
        self.assertFalse(ApiRequest.objects.filter(name="Odd").exists())
        self.assertEqual(report.counts["requests_skipped"], 1)
        self.assertEqual(report.counts["auth_dropped_oauth2"], 1)
        self.assertEqual(report.counts["scripts_dropped"], 1)

    def test_variables_and_secrets(self):
        report = self.run_import()
        self.assertEqual(Variable.objects.get(collection__name="Gateway", key="base").value, "https://x.test")
        self.assertFalse(Variable.objects.filter(key="old").exists())
        token = Variable.objects.get(environment__name="Prod", key="token")
        self.assertTrue(token.is_secret)
        self.assertEqual(token.value, "abc")
        self.assertFalse(Variable.objects.filter(key="off").exists())
        self.assertEqual(report.counts["secret_values_empty"], 1)

    def test_second_run_creates_nothing(self):
        self.run_import()
        before = (Workspace.objects.count(), Collection.objects.count(), ApiRequest.objects.count(), Environment.objects.count())
        report = self.run_import()
        after = (Workspace.objects.count(), Collection.objects.count(), ApiRequest.objects.count(), Environment.objects.count())
        self.assertEqual(before, after)
        self.assertEqual(report.counts["collections_already_imported"], 1)
        self.assertEqual(report.counts["environments_already_imported"], 1)

    def test_dry_run_saves_nothing(self):
        report = self.run_import(dry_run=True)
        self.assertEqual(Workspace.objects.count(), 0)
        self.assertEqual(report.counts["requests"], 4)

    def test_one_bad_workspace_does_not_stop_the_others(self):
        bad = self.root / "bad"
        bad.mkdir()
        (bad / "workspace.json").write_text("{not json")
        report = self.run_import()
        self.assertEqual(report.counts["workspaces_failed"], 1)
        self.assertEqual(Workspace.objects.count(), 1)

    def test_environment_name_clash_gets_suffix(self):
        workspace = Workspace.objects.create(name="Payments", import_source_id="ws-1")
        Environment.objects.create(workspace=workspace, name="Prod")
        self.run_import()
        self.assertEqual(sorted(Environment.objects.values_list("name", flat=True)), ["Prod", "Prod (2)"])

    def test_non_v2_collection_is_skipped(self):
        for path in self.root.rglob("col-1.json"):
            path.write_text(json.dumps({"info": {"_postman_id": "c", "name": "Old", "schema": "v1"}, "item": []}))
        report = self.run_import()
        self.assertEqual(report.counts["collections_skipped"], 1)
        self.assertEqual(Collection.objects.count(), 0)

    def test_oversized_body_is_dropped_but_request_kept(self):
        data = json.loads(json.dumps(COLLECTION))
        data["item"][3] = {
            "name": "Huge",
            "request": {"method": "POST", "url": "{{base}}/h", "body": {"mode": "raw", "raw": "x" * (5 * 1024 * 1024 + 1)}},
        }
        for path in self.root.rglob("col-1.json"):
            path.write_text(json.dumps(data))
        report = self.run_import()
        huge = ApiRequest.objects.get(name="Huge")
        self.assertEqual((huge.body_type, huge.body_raw), ("none", ""))
        self.assertEqual(report.counts["bodies_too_large"], 1)
