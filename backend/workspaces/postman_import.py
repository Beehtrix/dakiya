"""Import Postman workspaces into Fiberline.

Input is a folder written by `tools/postman_pull.py`:

    <dir>/<workspace folder>/workspace.json        {"id", "name"}
    <dir>/<workspace folder>/collections/*.json    Postman collection v2.x
    <dir>/<workspace folder>/environments/*.json   Postman environment
    <dir>/<workspace folder>/globals.json          optional, Postman globals export

Each Postman id is kept in `import_source_id`, so running the import again skips what exists.
Anything Fiberline cannot represent (scripts, OAuth2 and other auth types, GraphQL
mode, ...) is dropped and counted in the report. Nothing here logs variable or auth values.
"""

import json
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path

from django.db import transaction

from .models import (
    ApiRequest,
    AuthType,
    BodyType,
    Collection,
    Environment,
    Folder,
    HttpMethod,
    Role,
    SavedResponse,
    Variable,
    Workspace,
    WorkspaceMember,
)

MAX_WARNINGS = 200
# Bodies above this are dropped: MariaDB packets are limited (16 MB) and editors cannot cope.
MAX_BODY_BYTES = 5 * 1024 * 1024
RAW_CONTENT_TYPES = {
    "xml": "application/xml",
    "html": "text/html",
    "text": "text/plain",
    "javascript": "application/javascript",
}
METHODS = {m.value for m in HttpMethod}


@dataclass
class Report:
    counts: Counter = field(default_factory=Counter)
    warnings: list = field(default_factory=list)

    def warn(self, message: str) -> None:
        self.counts["warnings"] += 1
        if len(self.warnings) < MAX_WARNINGS:
            self.warnings.append(message)


# ---------- helpers ----------


def _rows(items, *, with_type=False):
    """Postman key/value list -> Fiberline rows. Disabled rows are kept, switched off."""
    rows = []
    for item in items or []:
        if not isinstance(item, dict) or item.get("key") is None:
            continue
        row = {
            "key": str(item["key"]),
            "value": "" if item.get("value") is None else str(item["value"]),
            "enabled": not item.get("disabled", False),
        }
        if with_type:
            row["type"] = "file" if item.get("type") == "file" else "text"
            if row["type"] == "file":
                # The path is on the exporter's computer; each person picks the file again.
                row["value"] = ""
                row["src"] = ""
        rows.append(row)
    return rows


def _auth_values(auth, kind):
    """Postman stores auth parameters as a list of {key, value} (v2.1) or a plain dict (v2.0)."""
    raw = auth.get(kind) or []
    if isinstance(raw, dict):
        return {k: v for k, v in raw.items()}
    return {p.get("key"): p.get("value") for p in raw if isinstance(p, dict)}


def _split_url(url):
    """Return (url without query string, param rows). Params live apart from the URL in Fiberline."""
    if isinstance(url, str):
        raw, query = url, None
    elif isinstance(url, dict):
        raw, query = url.get("raw") or "", url.get("query")
    else:
        return "", []
    base, _, tail = raw.partition("?")
    base = base.partition("#")[0]
    if query is None and tail:
        query = []
        for pair in tail.partition("#")[0].split("&"):
            key, _, value = pair.partition("=")
            if key or value:
                query.append({"key": key, "value": value})
    return base, _rows(query)


def _body(request_body, headers, report, where):
    """Return (body_type, body_raw, body_fields)."""
    if not isinstance(request_body, dict) or request_body.get("disabled"):
        return BodyType.NONE, "", []
    mode = request_body.get("mode")
    if mode == "raw":
        language = (((request_body.get("options") or {}).get("raw") or {}).get("language")) or "text"
        content_type = RAW_CONTENT_TYPES.get(language)
        # Postman sends JSON bodies with Content-Type set for you; Fiberline defaults to JSON too.
        if content_type and not any(h["key"].lower() == "content-type" for h in headers):
            headers.append({"key": "Content-Type", "value": content_type, "enabled": True})
        raw = request_body.get("raw") or ""
        if len(raw.encode("utf-8")) > MAX_BODY_BYTES:
            report.counts["bodies_too_large"] += 1
            report.warn(f"{where}: body is {len(raw) // 1048576} MB, over the 5 MB limit; body dropped.")
            return BodyType.NONE, "", []
        return BodyType.RAW, raw, []
    if mode == "urlencoded":
        return BodyType.URLENCODED, "", _rows(request_body.get("urlencoded"))
    if mode == "formdata":
        rows = _rows(request_body.get("formdata"), with_type=True)
        files = sum(1 for r in rows if r["type"] == "file")
        if files:
            report.counts["file_fields_to_repick"] += files
        return BodyType.FORM_DATA, "", rows
    if mode == "file":
        report.counts["file_fields_to_repick"] += 1
        return BodyType.BINARY, "", [{"key": "file", "value": "", "enabled": True, "type": "file", "src": ""}]
    if mode == "graphql":
        graphql = request_body.get("graphql") or {}
        payload = {"query": graphql.get("query") or ""}
        variables = graphql.get("variables")
        if variables:
            try:
                payload["variables"] = json.loads(variables) if isinstance(variables, str) else variables
            except ValueError:
                payload["variables"] = {}
                report.warn(f"{where}: GraphQL variables were not valid JSON and were dropped.")
        report.counts["graphql_as_raw"] += 1
        return BodyType.RAW, json.dumps(payload, indent=2), []
    if mode:
        report.warn(f"{where}: body type '{mode}' is not supported; body dropped.")
    return BodyType.NONE, "", []


def _auth(auth, headers, params, report, where):
    """Return (auth_type, auth_config). API-key auth becomes a header or param row."""
    kind = (auth or {}).get("type")
    if kind in (None, "noauth"):
        return AuthType.NONE, {}
    if kind == "bearer":
        return AuthType.BEARER, {"token": str(_auth_values(auth, "bearer").get("token") or "")}
    if kind == "basic":
        values = _auth_values(auth, "basic")
        return AuthType.BASIC, {
            "username": str(values.get("username") or ""),
            "password": str(values.get("password") or ""),
        }
    if kind == "apikey":
        values = _auth_values(auth, "apikey")
        row = {"key": str(values.get("key") or ""), "value": str(values.get("value") or ""), "enabled": True}
        if row["key"]:
            (params if values.get("in") == "query" else headers).append(row)
            report.counts["apikey_as_row"] += 1
        return AuthType.NONE, {}
    report.counts[f"auth_dropped_{kind}"] += 1
    report.warn(f"{where}: '{kind}' auth is not supported; set it again in Fiberline.")
    return AuthType.NONE, {}


def _truncate(value, limit):
    return (value or "")[:limit]


def _has_dynamic_variable(*texts):
    return any("{{$" in text for text in texts if isinstance(text, str))


# ---------- collection ----------


class _CollectionImporter:
    def __init__(self, collection, user, report):
        self.collection = collection
        self.user = user
        self.report = report

    def walk(self, items, parent, inherited_auth, path):
        folders = requests = 0
        for item in items or []:
            if not isinstance(item, dict):
                continue
            name = item.get("name") or "Untitled"
            where = f"{self.collection.name} / {path}{name}"
            # Folders hold auth on the item; requests hold it inside "request".
            own = item.get("auth")
            if own is None and isinstance(item.get("request"), dict):
                own = item["request"].get("auth")
            auth = inherited_auth if (not own or own.get("type") == "inherit") else own
            if "item" in item:
                folder = Folder.objects.create(
                    collection=self.collection, parent=parent, name=_truncate(name, 200), position=folders
                )
                folders += 1
                self.report.counts["folders"] += 1
                if item.get("event"):
                    self.report.counts["scripts_dropped"] += 1
                self.walk(item["item"], folder, auth, f"{path}{name} / ")
            elif "request" in item:
                self.request(item, parent, auth, where, requests)
                requests += 1

    def request(self, item, folder, auth, where, position):
        report = self.report
        request = item["request"] if isinstance(item["request"], dict) else {"url": item["request"], "method": "GET"}
        method = str(request.get("method") or "GET").upper()
        if method not in METHODS:
            report.counts["requests_skipped"] += 1
            report.warn(f"{where}: method {method} is not supported; request skipped.")
            return
        url, params = _split_url(request.get("url"))
        headers = _rows(request.get("header"))
        body_type, body_raw, body_fields = _body(request.get("body"), headers, report, where)
        auth_type, auth_config = _auth(auth, headers, params, report, where)
        if item.get("event"):
            report.counts["scripts_dropped"] += 1
        if _has_dynamic_variable(url, body_raw, json.dumps(headers)):
            report.counts["dynamic_variables"] += 1
            report.warn(f"{where}: uses a Postman dynamic variable ({{{{$...}}}}); Fiberline does not fill it.")
        created = ApiRequest.objects.create(
            collection=self.collection,
            folder=folder,
            name=_truncate(item.get("name") or "Untitled", 200),
            method=method,
            url=url,
            params=params,
            headers=headers,
            body_type=body_type,
            body_raw=body_raw,
            body_fields=body_fields,
            auth_type=auth_type,
            auth_config=auth_config,
            position=position,
            created_by=self.user,
        )
        report.counts["requests"] += 1
        for example in item.get("response") or []:
            self.example(created, example, request)

    def example(self, request, example, fallback):
        if not isinstance(example, dict):
            return
        original = example.get("originalRequest") if isinstance(example.get("originalRequest"), dict) else fallback
        url, params = _split_url(original.get("url"))
        headers = _rows(original.get("header"))
        body_type, body_raw, body_fields = _body(original.get("body"), headers, self.report, "example")
        status = example.get("code")
        if not isinstance(status, int) or not 100 <= status <= 599:
            self.report.counts["examples_skipped"] += 1
            return
        body = example.get("body") or ""
        if len(body.encode("utf-8")) > MAX_BODY_BYTES:
            self.report.counts["examples_skipped"] += 1
            self.report.warn(f"{request.name}: example '{example.get('name')}' is over 5 MB; skipped.")
            return
        SavedResponse.objects.create(
            request=request,
            name=_truncate(example.get("name") or str(status), 200),
            request_snapshot={
                "method": str(original.get("method") or request.method).upper(),
                "url": url,
                "params": params,
                "headers": headers,
                "body_type": body_type,
                "body_raw": body_raw,
                "body_fields": body_fields,
                "auth_type": AuthType.NONE,
            },
            status=status,
            status_text=_truncate(example.get("status"), 100),
            headers=_rows(example.get("header")),
            body=body,
            size_bytes=len(body.encode("utf-8")),
            created_by=self.user,
        )
        self.report.counts["examples"] += 1


def _save_variables(report, items, *, environment=None, collection=None, label):
    seen = {}
    for item in items or []:
        if not isinstance(item, dict) or not item.get("key"):
            continue
        if item.get("disabled") or item.get("enabled") is False:
            report.counts["variables_disabled_skipped"] += 1
            continue
        key = str(item["key"])
        if len(key) > 255:
            report.warn(f"{label}: variable name longer than 255 characters skipped.")
            continue
        value = "" if item.get("value") is None else str(item["value"])
        secret = item.get("type") == "secret"
        if secret and not value:
            report.counts["secret_values_empty"] += 1
        seen[key] = (value, secret)  # a repeated key keeps the last value
    for key, (value, secret) in seen.items():
        Variable.objects.create(
            environment=environment, collection=collection, key=key, value=value, is_secret=secret
        )
        report.counts["variables"] += 1


def import_collection(workspace, data, user, report):
    info = data.get("info") or {}
    uid = str(info.get("_postman_id") or info.get("id") or "")
    if uid and Collection.objects.filter(workspace=workspace, import_source_id=uid).exists():
        report.counts["collections_already_imported"] += 1
        return
    schema = str(info.get("schema") or "")
    if "v2." not in schema:
        report.counts["collections_skipped"] += 1
        report.warn(f"Collection '{info.get('name')}': schema '{schema or 'unknown'}' is not v2.x; skipped.")
        return
    collection = Collection.objects.create(
        workspace=workspace,
        name=_truncate(info.get("name") or "Untitled", 200),
        description=info.get("description") if isinstance(info.get("description"), str) else "",
        import_source_id=uid,
        created_by=user,
    )
    report.counts["collections"] += 1
    if data.get("event"):
        report.counts["scripts_dropped"] += 1
    _save_variables(report, data.get("variable"), collection=collection, label=collection.name)
    _CollectionImporter(collection, user, report).walk(data.get("item"), None, data.get("auth"), "")


def import_environment(workspace, data, report, *, source_id=""):
    uid = str(data.get("id") or source_id or "")
    if uid and Environment.objects.filter(workspace=workspace, import_source_id=uid).exists():
        report.counts["environments_already_imported"] += 1
        return
    base = _truncate(data.get("name") or "Environment", 120)
    name, n = base, 2
    while Environment.objects.filter(workspace=workspace, name=name).exists():
        name = f"{base[:110]} ({n})"
        n += 1
    environment = Environment.objects.create(workspace=workspace, name=name, import_source_id=uid)
    report.counts["environments"] += 1
    _save_variables(report, data.get("values"), environment=environment, label=name)


# ---------- workspace and folder ----------


def import_workspace(folder: Path, user, report) -> None:
    meta = json.loads((folder / "workspace.json").read_text(encoding="utf-8"))
    uid = str(meta.get("id") or "")
    workspace = Workspace.objects.filter(import_source_id=uid).first() if uid else None
    if workspace is None:
        workspace = Workspace.objects.create(
            name=_truncate(meta.get("name") or folder.name, 120), import_source_id=uid, created_by=user
        )
        WorkspaceMember.objects.create(workspace=workspace, user=user, role=Role.ADMIN)
        report.counts["workspaces"] += 1
    else:
        report.counts["workspaces_existing"] += 1

    for path in sorted((folder / "collections").glob("*.json")):
        data = json.loads(path.read_text(encoding="utf-8"))
        # Pull script wraps nothing: the file is the collection itself, but accept {"collection": ...}.
        import_collection(workspace, data.get("collection", data), user, report)
    for path in sorted((folder / "environments").glob("*.json")):
        data = json.loads(path.read_text(encoding="utf-8"))
        import_environment(workspace, data.get("environment", data), report, source_id=path.stem)
    globals_file = folder / "globals.json"
    if globals_file.exists():
        data = json.loads(globals_file.read_text(encoding="utf-8"))
        data = {"id": f"globals:{uid}", "name": "Globals", "values": data.get("values", [])}
        import_environment(workspace, data, report)


def import_directory(root: Path, user, *, dry_run: bool) -> Report:
    """Import every workspace folder under `root`. Each workspace is all-or-nothing, so a
    failure leaves the others untouched. A dry run does the same work and rolls it back."""
    report = Report()
    for folder in sorted(p for p in root.iterdir() if (p / "workspace.json").exists()):
        try:
            with transaction.atomic():
                import_workspace(folder, user, report)
                if dry_run:
                    transaction.set_rollback(True)
        except Exception as exc:  # report and carry on with the next workspace
            report.counts["workspaces_failed"] += 1
            report.warn(f"Workspace folder '{folder.name}' failed and was rolled back: {type(exc).__name__}: {exc}")
    return report
