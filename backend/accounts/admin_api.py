"""Users and roles: the admin page's API, and changing one's own password.

Only members of fiberline-admins (from Authelia's Remote-Groups header) may use the admin
endpoints. Every change is written to AuditEntry. Passwords are never stored or logged here:
a new temporary password is returned once, to the admin who asked for it.
"""

import logging
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.db.models import Count
from django.utils import timezone
from ldap3.core.exceptions import LDAPException
from rest_framework import serializers
from rest_framework.exceptions import APIException, NotFound, ValidationError
from rest_framework.permissions import BasePermission, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from workspaces.models import CollectionMember, Role, WorkspaceMember

from .authentication import ADMIN_GROUP
from .directory import ROLES, DirectoryUnavailable, UserExists, UserNotFound, generate_password, get_directory
from .models import AuditEntry

log = logging.getLogger(__name__)
User = get_user_model()

USERNAME_PATTERN = r"^[a-z][a-z0-9._-]{1,31}$"
PASSWORD_MIN = 12
PASSWORD_MAX = 128
WRONG_PASSWORD_LIMIT = 5
WRONG_PASSWORD_WINDOW = timedelta(minutes=15)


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
    message = "Only Fiberline admins can manage users."

    def has_permission(self, request, view):
        return ADMIN_GROUP in getattr(request.user, "directory_groups", [])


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
    User.objects.filter(username=username).update(is_active=active, is_staff=active and role == "admin")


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
            raise ValidationError({"detail": "Fiberline needs at least one active admin."})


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
        audit(request, "user.create", du.username, {"role": du.role, "email": du.email, "display_name": du.display_name})
        return Response({"user": user_json(du), "temporary_password": password}, status=201)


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
        call_directory(directory.delete_user, username)
        # The local record stays (it owns history such as created requests), but cannot sign in.
        User.objects.filter(username=username).update(is_active=False, is_staff=False)
        audit(request, "user.delete", username, {"role": current.role, "email": current.email})
        return Response(status=204)


class ResetPasswordView(APIView):
    permission_classes = [IsAuthenticated, IsDirectoryAdmin]

    def post(self, request, username):
        if username == request.user.username:
            raise ValidationError({"detail": "Change your own password from the account menu."})
        password = generate_password()
        call_directory(get_directory().set_password, username, password)
        audit(request, "user.reset_password", username)
        return Response({"temporary_password": password})


class RevokeAccessView(APIView):
    """Removes one workspace membership or collection share of a user."""

    permission_classes = [IsAuthenticated, IsDirectoryAdmin]

    def delete(self, request, username, kind, pk):
        model = {"workspace": WorkspaceMember, "collection": CollectionMember}.get(kind)
        if model is None:
            raise NotFound("Unknown access type.")
        member = model.objects.filter(pk=pk, user__username=username).first()
        if member is None:
            raise NotFound("No such access for this user.")
        if kind == "workspace" and member.role == Role.ADMIN:
            admins = WorkspaceMember.objects.filter(workspace_id=member.workspace_id, role=Role.ADMIN).count()
            if admins <= 1:
                raise ValidationError({"detail": "This is the workspace's only admin. Make someone else admin first."})
        name = member.workspace.name if kind == "workspace" else member.collection.name
        member.delete()
        audit(request, f"access.revoke_{kind}", username, {"name": name, "role": member.role})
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
        data = ChangePasswordSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        username = request.user.username
        since = timezone.now() - WRONG_PASSWORD_WINDOW
        wrong = AuditEntry.objects.filter(target=username, action="password.wrong", created_at__gte=since).count()
        if wrong >= WRONG_PASSWORD_LIMIT:
            raise TooManyAttempts()
        directory = get_directory()
        if not call_directory(directory.check_password, username, data.validated_data["current_password"]):
            audit(request, "password.wrong", username)
            raise ValidationError({"current_password": ["This is not your current password."]})
        call_directory(directory.set_password, username, data.validated_data["new_password"])
        audit(request, "password.change", username)
        return Response(status=204)
