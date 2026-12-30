"""Users and roles: the admin page's API, and changing one's own password.

Only members of dakiya-admins (from Authelia's Remote-Groups header) may use the admin
endpoints. Every change is written to AuditEntry. Passwords are never stored or logged here:
a new temporary password is returned once, to the admin who asked for it.
"""

import csv
import io
import logging
import re

from django.contrib.auth import get_user_model
from django.contrib.auth.password_validation import validate_password
from django.core.cache import cache
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.db.models import Count
from ldap3.core.exceptions import LDAPException
from rest_framework import serializers
from rest_framework.exceptions import APIException, NotFound, ValidationError
from rest_framework.permissions import BasePermission, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from workspaces.models import CollectionMember, Role, Workspace, WorkspaceMember, WorkspacePresence

from .authentication import ADMIN_GROUP, BETA_GROUP
from .directory import ROLES, DirectoryUnavailable, UserExists, UserNotFound, generate_password, get_directory
from .models import AuditEntry

log = logging.getLogger(__name__)
User = get_user_model()

USERNAME_PATTERN = r"^[a-z][a-z0-9._-]{1,31}$"
PASSWORD_MIN = 12
PASSWORD_MAX = 128
WRONG_PASSWORD_LIMIT = 5
WRONG_PASSWORD_WINDOW_SECONDS = 15 * 60


def _wrong_password_key(username: str) -> str:
    return f"pwd-wrong:{username}"


def _record_wrong_password(username: str) -> int:
    key = _wrong_password_key(username)
    if cache.add(key, 1, timeout=WRONG_PASSWORD_WINDOW_SECONDS):
        return 1
    try:
        return cache.incr(key)
    except ValueError:
        if cache.add(key, 1, timeout=WRONG_PASSWORD_WINDOW_SECONDS):
            return 1
        return cache.incr(key)


class DirectoryDown(APIException):
    status_code = 503
    default_detail = "The user directory is not reachable. Try again shortly."


class Conflict(APIException):
    status_code = 409


class TooManyAttempts(APIException):
    status_code = 429
    default_detail = "Too many wrong passwords. Wait 15 minutes and try again."


def call_directory(method, *args, **kwargs):
    """Runs a directory call and turns its errors into API errors."""
    try:
        return method(*args, **kwargs)
    except UserNotFound as exc:
        raise NotFound(str(exc)) from exc
    except UserExists as exc:
        raise Conflict(str(exc)) from exc
    except DirectoryUnavailable as exc:
        raise DirectoryDown(str(exc)) from exc
    except LDAPException as exc:
        log.exception("LDAP operation failed")
        raise DirectoryDown("The user directory refused the change. See the backend log.") from exc


class IsDirectoryAdmin(BasePermission):
    message = "Only Dakiya admins can manage users."

    def has_permission(self, request, view):
        groups = getattr(request.user, "directory_groups", [])
        return ADMIN_GROUP in groups and BETA_GROUP not in groups


def audit(request, action, target, details=None):
    AuditEntry.objects.create(
        actor=request.user,
        actor_username=request.user.username,
        action=action,
        target=target,
        details=details or {},
    )


def sync_local_user(username, *, role, active):
    """Keeps the local copy in step, so a disabled user is refused at once, not only at the gateway."""
    User.objects.filter(username=username).update(
        is_active=active, is_staff=active and role == "admin", is_beta=role == "beta"
    )


def require_password_change(du):
    """The user must replace the password an admin was just given before using Dakiya."""
    user, _ = User.objects.get_or_create(username=du.username, defaults={"email": du.email})
    if not user.must_change_password:
        user.must_change_password = True
        user.save(update_fields=["must_change_password"])


def user_json(du, local=None, workspaces=0, collections=0):
    return {
        "username": du.username,
        "display_name": du.display_name,
        "email": du.email,
        "role": du.role,
        "active": du.active,
        "last_seen_at": local.last_seen_at if local else None,
        "workspaces": workspaces,
        "collections": collections,
    }


def count_by_user(model, users):
    rows = model.objects.filter(user__in=users).values("user__username").annotate(n=Count("id"))
    return {row["user__username"]: row["n"] for row in rows}


# ---------- serializers ----------


class CreateUserSerializer(serializers.Serializer):
    username = serializers.RegexField(
        USERNAME_PATTERN,
        error_messages={
            "invalid": "Use 2 to 32 lowercase letters, digits, dots, dashes or underscores, starting with a letter."
        },
    )
    display_name = serializers.CharField(max_length=100)
    email = serializers.EmailField(max_length=254)
    role = serializers.ChoiceField(choices=ROLES)


class UpdateUserSerializer(serializers.Serializer):
    display_name = serializers.CharField(max_length=100, required=False)
    email = serializers.EmailField(max_length=254, required=False)
    role = serializers.ChoiceField(choices=ROLES, required=False)
    active = serializers.BooleanField(required=False)

    def validate(self, attrs):
        if not attrs:
            raise serializers.ValidationError("Nothing to change.")
        return attrs


class ChangePasswordSerializer(serializers.Serializer):
    current_password = serializers.CharField(max_length=PASSWORD_MAX, trim_whitespace=False)
    new_password = serializers.CharField(min_length=PASSWORD_MIN, max_length=PASSWORD_MAX, trim_whitespace=False)

    def validate(self, attrs):
        if attrs["current_password"] == attrs["new_password"]:
            raise serializers.ValidationError({"new_password": ["Choose a password different from the current one."]})
        try:
            validate_password(attrs["new_password"], user=self.context.get("user"))
        except DjangoValidationError as exc:
            raise serializers.ValidationError({"new_password": list(exc.messages)}) from exc
        return attrs


# ---------- guards ----------


def guard_admin_change(request, current, *, role=None, active=None, deleting=False):
    """Refuses changes that would lock admins out."""
    loses_admin = current.role == "admin" and current.active and (
        deleting or active is False or (role is not None and role != "admin")
    )
    if current.username == request.user.username and (loses_admin or active is False or deleting):
        raise ValidationError({"detail": "You cannot remove your own admin role, disable yourself or delete yourself."})
    if loses_admin:
        admins = [u for u in call_directory(get_directory().list_users) if u.role == "admin" and u.active]
        if len(admins) <= 1:
            raise ValidationError({"detail": "Dakiya needs at least one active admin."})


# ---------- views ----------


class UserListView(APIView):
    permission_classes = [IsAuthenticated, IsDirectoryAdmin]

    def get(self, request):
        users = call_directory(get_directory().list_users)
        local = {u.username: u for u in User.objects.filter(username__in=[u.username for u in users])}
        ws = count_by_user(WorkspaceMember, local.values())
        cols = count_by_user(CollectionMember, local.values())
        return Response(
            [user_json(u, local.get(u.username), ws.get(u.username, 0), cols.get(u.username, 0)) for u in users]
        )

    def post(self, request):
        data = CreateUserSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        v = data.validated_data
        password = generate_password()
        du = call_directory(
            get_directory().create_user, v["username"], v["display_name"].strip(), v["email"], v["role"], password
        )
        # Someone deleted earlier and created again under the same name gets their record back.
        sync_local_user(du.username, role=du.role, active=True)
        require_password_change(du)
        audit(request, "user.create", du.username, {"role": du.role, "email": du.email, "display_name": du.display_name})
        return Response({"user": user_json(du), "temporary_password": password}, status=201)


IMPORT_MAX_ROWS = 500
IMPORT_MAX_BYTES = 256 * 1024
IMPORT_COLUMNS = {
    "username": "username",
    "user": "username",
    "name": "display_name",
    "display_name": "display_name",
    "display name": "display_name",
    "full name": "display_name",
    "email": "email",
    "e-mail": "email",
    "mail": "email",
    "role": "role",
}


class ImportSerializer(serializers.Serializer):
    csv = serializers.CharField(max_length=IMPORT_MAX_BYTES, trim_whitespace=False)
    dry_run = serializers.BooleanField(default=False)


def name_from_email(email):
    local = email.split("@", 1)[0]
    return " ".join(p.capitalize() for p in re.split(r"[._-]+", local) if p) or local


def parse_import(text, existing):
    """Reads the CSV into rows and per-row problems. `existing` maps usernames and emails in use.

    Columns (header row, any order, case ignored): email (required), name, username, role.
    A blank name comes from the email; a blank username is the part of the email before @;
    a blank role is viewer.
    """
    reader = csv.reader(io.StringIO(text.lstrip("\ufeff")))
    try:
        header = next(reader)
    except StopIteration:
        raise ValidationError({"csv": ["The file is empty."]}) from None
    columns = [IMPORT_COLUMNS.get(h.strip().lower()) for h in header]
    if "email" not in columns:
        raise ValidationError({"csv": ["The first row must name the columns, and one of them must be email."]})

    rows, errors = [], []
    seen_users, seen_emails = {}, {}
    for line, values in enumerate(reader, start=2):
        if not any(v.strip() for v in values):
            continue
        if len(rows) >= IMPORT_MAX_ROWS:
            raise ValidationError({"csv": [f"Import at most {IMPORT_MAX_ROWS} users at a time."]})
        raw = {}
        for column, value in zip(columns, values):
            if column and column not in raw:
                raw[column] = value.strip()
        email = raw.get("email", "")
        row = {
            "line": line,
            "email": email,
            "username": raw.get("username", "") or email.split("@", 1)[0].lower(),
            "display_name": raw.get("display_name", "") or (name_from_email(email) if email else ""),
            "role": (raw.get("role", "") or "viewer").lower(),
        }
        data = CreateUserSerializer(data=row)
        problems = []
        if not data.is_valid():
            for field, messages in data.errors.items():
                problems += [f"{field.replace('_', ' ')}: {m}" for m in messages]
        username, mail = row["username"], email.lower()
        if username in existing["usernames"]:
            problems.append(f'username: "{username}" already exists.')
        elif username in seen_users:
            problems.append(f'username: "{username}" is also on line {seen_users[username]}.')
        if mail and mail in existing["emails"]:
            problems.append(f"email: {email} already belongs to {existing['emails'][mail]}.")
        elif mail and mail in seen_emails:
            problems.append(f"email: also on line {seen_emails[mail]}.")
        seen_users.setdefault(username, line)
        if mail:
            seen_emails.setdefault(mail, line)
        rows.append(row)
        if problems:
            errors.append({"line": line, "messages": problems})
    if not rows:
        raise ValidationError({"csv": ["The file has no users after the header row."]})
    return rows, errors


class ImportUsersView(APIView):
    """Adds many users from CSV text. Checks every row first and adds nobody if any row is wrong.

    Each new user gets a generated password, returned once, and must change it at first sign-in.
    `dry_run` only checks. The directory cannot add users in one transaction: if it fails part way,
    the users added so far are returned with their passwords and the rest are listed as not added.
    """

    permission_classes = [IsAuthenticated, IsDirectoryAdmin]

    def post(self, request):
        data = ImportSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        directory = get_directory()
        current = call_directory(directory.list_users)
        existing = {
            "usernames": {u.username.lower() for u in current},
            "emails": {u.email.lower(): u.username for u in current if u.email},
        }
        rows, errors = parse_import(data.validated_data["csv"], existing)
        preview = [{k: r[k] for k in ("line", "username", "display_name", "email", "role")} for r in rows]
        if data.validated_data["dry_run"]:
            return Response({"rows": preview, "errors": errors})
        if errors:
            return Response({"rows": preview, "errors": errors}, status=400)

        created, failed = [], []
        for index, row in enumerate(rows):
            password = generate_password()
            try:
                du = directory.create_user(row["username"], row["display_name"], row["email"], row["role"], password)
            except UserExists as exc:
                failed.append({"line": row["line"], "username": row["username"], "message": str(exc)})
                continue
            except (DirectoryUnavailable, LDAPException):
                log.exception("Directory failed during CSV import")
                failed += [
                    {"line": r["line"], "username": r["username"], "message": "Not added: the directory stopped answering."}
                    for r in rows[index:]
                ]
                break
            sync_local_user(du.username, role=du.role, active=True)
            require_password_change(du)
            audit(request, "user.create", du.username, {"role": du.role, "email": du.email, "display_name": du.display_name, "source": "csv"})
            created.append({**user_json(du), "temporary_password": password})
        return Response({"created": created, "failed": failed}, status=201 if created else 409)


class UserDetailView(APIView):
    permission_classes = [IsAuthenticated, IsDirectoryAdmin]

    def get(self, request, username):
        du = call_directory(get_directory().get_user, username)
        local = User.objects.filter(username=username).first()
        workspaces = (
            WorkspaceMember.objects.filter(user=local).select_related("workspace").order_by("workspace__name")
            if local
            else []
        )
        collections = (
            CollectionMember.objects.filter(user=local)
            .select_related("collection", "collection__workspace")
            .order_by("collection__name")
            if local
            else []
        )
        body = user_json(du, local, len(workspaces), len(collections))
        body["access"] = [
            {"kind": "workspace", "id": m.id, "name": m.workspace.name, "role": m.role} for m in workspaces
        ] + [
            {
                "kind": "collection",
                "id": m.id,
                "name": m.collection.name,
                "workspace": m.collection.workspace.name,
                "role": m.role,
            }
            for m in collections
        ]
        return Response(body)

    def patch(self, request, username):
        data = UpdateUserSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        v = data.validated_data
        directory = get_directory()
        current = call_directory(directory.get_user, username)
        guard_admin_change(request, current, role=v.get("role"), active=v.get("active"))
        du = call_directory(
            directory.update_user,
            username,
            display_name=v["display_name"].strip() if "display_name" in v else None,
            email=v.get("email"),
            role=v.get("role"),
            active=v.get("active"),
        )
        sync_local_user(du.username, role=du.role, active=du.active)
        before = {k: getattr(current, k) for k in v}
        after = {k: getattr(du, k) for k in v}
        changed = {k: {"from": before[k], "to": after[k]} for k in v if before[k] != after[k]}
        if changed:
            audit(request, "user.update", username, changed)
        local = User.objects.filter(username=username).first()
        return Response(user_json(du, local))

    def delete(self, request, username):
        directory = get_directory()
        current = call_directory(directory.get_user, username)
        guard_admin_change(request, current, deleting=True)
        local = User.objects.filter(username=username).first()
        if local is not None:
            admin_ws_ids = list(
                WorkspaceMember.objects.filter(user=local, role=Role.ADMIN).values_list("workspace_id", flat=True)
            )
            if admin_ws_ids:
                sole_admin_ws = [
                    ws.name
                    for ws in Workspace.objects.filter(pk__in=admin_ws_ids).order_by("name")
                    if not WorkspaceMember.objects.filter(workspace=ws, role=Role.ADMIN).exclude(user=local).exists()
                ]
                if sole_admin_ws:
                    raise ValidationError(
                        {
                            "detail": (
                                "This user is the only admin of: "
                                f"{', '.join(sole_admin_ws[:5])}{' ...' if len(sole_admin_ws) > 5 else ''}. "
                                "Make someone else admin first."
                            )
                        }
                    )
        call_directory(directory.delete_user, username)
        with transaction.atomic():
            # The local record stays (it owns history such as created requests), but cannot sign in
            # and loses all memberships and presence so reusing the username cannot inherit old access.
            if local is not None:
                ws_ids = list(
                    WorkspaceMember.objects.filter(user=local).values_list("workspace_id", flat=True)
                )
                if ws_ids:
                    list(Workspace.objects.select_for_update().filter(pk__in=ws_ids).order_by("id"))
                WorkspaceMember.objects.filter(user=local).delete()
                CollectionMember.objects.filter(user=local).delete()
                WorkspacePresence.objects.filter(user=local).delete()
                User.objects.filter(pk=local.pk).update(is_active=False, is_staff=False, is_beta=False)
            audit(request, "user.delete", username, {"role": current.role, "email": current.email})
        return Response(status=204)


class ResetPasswordView(APIView):
    permission_classes = [IsAuthenticated, IsDirectoryAdmin]

    def post(self, request, username):
        if username == request.user.username:
            raise ValidationError({"detail": "Change your own password from the account menu."})
        password = generate_password()
        directory = get_directory()
        du = call_directory(directory.get_user, username)
        call_directory(directory.set_password, username, password)
        require_password_change(du)
        audit(request, "user.reset_password", username)
        return Response({"temporary_password": password})


class RevokeAccessView(APIView):
    """Removes one workspace membership or collection share of a user."""

    permission_classes = [IsAuthenticated, IsDirectoryAdmin]

    def delete(self, request, username, kind, pk):
        model = {"workspace": WorkspaceMember, "collection": CollectionMember}.get(kind)
        if model is None:
            raise NotFound("Unknown access type.")
        with transaction.atomic():
            member = model.objects.filter(pk=pk, user__username=username).first()
            if member is None:
                raise NotFound("No such access for this user.")
            if kind == "workspace":
                Workspace.objects.select_for_update().get(pk=member.workspace_id)
                member = WorkspaceMember.objects.filter(pk=pk, user__username=username).first()
                if member is None:
                    raise NotFound("No such access for this user.")
                if member.role == Role.ADMIN:
                    admins = WorkspaceMember.objects.filter(workspace_id=member.workspace_id, role=Role.ADMIN).count()
                    if admins <= 1:
                        raise ValidationError({"detail": "This is the workspace's only admin. Make someone else admin first."})
            name = member.workspace.name if kind == "workspace" else member.collection.name
            role = member.role
            member.delete()
            audit(request, f"access.revoke_{kind}", username, {"name": name, "role": role})
        return Response(status=204)


class AuditListView(APIView):
    permission_classes = [IsAuthenticated, IsDirectoryAdmin]

    def get(self, request):
        entries = AuditEntry.objects.all()[:200]
        return Response(
            [
                {
                    "id": e.id,
                    "created_at": e.created_at,
                    "actor": e.actor_username,
                    "action": e.action,
                    "target": e.target,
                    "details": e.details,
                }
                for e in entries
            ]
        )


class ChangeOwnPasswordView(APIView):
    """Any signed-in user can change their own password, given the current one."""

    def post(self, request):
        username = request.user.username
        key = _wrong_password_key(username)
        if (cache.get(key) or 0) >= WRONG_PASSWORD_LIMIT:
            raise TooManyAttempts()
        data = ChangePasswordSerializer(data=request.data, context={"user": request.user})
        data.is_valid(raise_exception=True)
        directory = get_directory()
        if not call_directory(directory.check_password, username, data.validated_data["current_password"]):
            attempts = _record_wrong_password(username)
            if attempts == WRONG_PASSWORD_LIMIT:
                audit(request, "password.wrong", username, {"locked": True, "attempts": attempts})
            else:
                log.warning("Wrong current password for %s (%s/%s)", username, attempts, WRONG_PASSWORD_LIMIT)
            raise ValidationError({"current_password": ["This is not your current password."]})
        cache.delete(key)
        call_directory(directory.set_password, username, data.validated_data["new_password"])
        User.objects.filter(username=username).update(must_change_password=False)
        audit(request, "password.change", username)
        return Response(status=204)
