"""Bulk sharing of workspaces and collections.

    GET  /api/workspaces/<id>/access/     who has access
    POST /api/workspaces/<id>/access/     {"usernames": [...], "role": "viewer" | "editor" | "admin" | "remove"}
    (the same under /api/collections/<id>/access/)

Who may change access:
  - Admins: anything, but a workspace always keeps at least one admin.
  - Editors: may add people and raise them up to editor. Lowering or removing access and
    granting admin need an admin, so an editor cannot take access away from anyone.
  - Viewers: nothing.
"""

from django.contrib.auth import get_user_model
from django.db import transaction
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied, ValidationError

from accounts.admin_api import audit, call_directory
from accounts.directory import get_directory

from . import permissions
from .models import CollectionMember, Role, Workspace, WorkspaceMember
from .permissions import ROLE_RANK

User = get_user_model()
REMOVE = "remove"
MAX_BATCH = 200


class ShareInput(serializers.Serializer):
    usernames = serializers.ListField(
        child=serializers.CharField(max_length=150), min_length=1, max_length=MAX_BATCH
    )
    role = serializers.ChoiceField(choices=[*Role.values, REMOVE])


def _resolve_users(usernames, actor):
    """Active local users, plus directory users who have not signed in yet (created here).
    A beta tester can name only other beta testers; anyone else counts as unknown, so the
    answer never confirms that a company username exists."""
    names = sorted(set(u.strip() for u in usernames if u.strip()))
    found = {u.username: u for u in User.objects.filter(username__in=names, is_active=True)}
    missing = [n for n in names if n not in found]
    if actor.is_beta:
        unknown = missing + [n for n, u in found.items() if not u.is_beta]
        if unknown:
            raise ValidationError({"usernames": [f"Unknown or disabled users: {', '.join(sorted(unknown))}."]})
        return [found[n] for n in names]
    if missing:
        known = {u.username for u in call_directory(get_directory().list_users) if u.active}
        unknown = [n for n in missing if n not in known]
        if unknown:
            raise ValidationError({"usernames": [f"Unknown or disabled users: {', '.join(unknown)}."]})
        for name in missing:
            found[name], _ = User.objects.get_or_create(username=name)
    return [found[n] for n in names]


def _check(actor_role, current, wanted):
    """Raises if an actor with actor_role may not move someone from current to wanted."""
    if not permissions.has_at_least(actor_role, Role.EDITOR):
        raise PermissionDenied("Only editors and admins can share.")
    if actor_role == Role.ADMIN:
        return
    if wanted == REMOVE:
        raise PermissionDenied("Only admins can remove access.")
    if wanted == Role.ADMIN:
        raise PermissionDenied("Only admins can give the admin role.")
    if current and ROLE_RANK[Role(current)] > ROLE_RANK[Role(wanted)]:
        raise PermissionDenied("Only admins can lower someone's role.")


def apply_share(request, *, member_model, parent_field, parent, actor_role, label):
    data = ShareInput(data=request.data)
    data.is_valid(raise_exception=True)
    wanted = data.validated_data["role"]
    users = _resolve_users(data.validated_data["usernames"], request.user)

    with transaction.atomic():
        if member_model is WorkspaceMember:
            # Lock the parent workspace so concurrent removals cannot both pass the last-admin check.
            Workspace.objects.select_for_update().get(pk=parent.pk)
        existing = {
            m.user_id: m
            for m in member_model.objects.select_for_update().filter(**{parent_field: parent}, user__in=users)
        }
        for user in users:
            member = existing.get(user.id)
            _check(actor_role, member.role if member else None, wanted)

        changes = []
        for user in users:
            member = existing.get(user.id)
            before = member.role if member else None
            if wanted == REMOVE:
                if member:
                    member.delete()
            elif member:
                if member.role != wanted:
                    member.role = wanted
                    member.save(update_fields=["role"])
            else:
                member_model.objects.create(**{parent_field: parent}, user=user, role=wanted)
            after = None if wanted == REMOVE else wanted
            if before != after:
                changes.append({"username": user.username, "from": before, "to": after})

        if member_model is WorkspaceMember and not WorkspaceMember.objects.filter(
            workspace=parent, role=Role.ADMIN
        ).exists():
            raise ValidationError("A workspace must keep at least one admin.")

        for change in changes:
            audit(request, f"share.{parent_field}", f"{label} (id {parent.id})", change)
    return changes


def workspace_access(workspace):
    return [
        {"username": m.user.username, "role": m.role, "inherited": None}
        for m in WorkspaceMember.objects.filter(workspace=workspace).select_related("user").order_by("user__username")
    ]


def collection_access(collection):
    """Direct shares and roles inherited from the workspace. Effective role = the higher one."""
    rows = {}
    for m in WorkspaceMember.objects.filter(workspace_id=collection.workspace_id).select_related("user"):
        rows[m.user.username] = {"username": m.user.username, "role": None, "inherited": m.role}
    for m in CollectionMember.objects.filter(collection=collection).select_related("user"):
        row = rows.setdefault(m.user.username, {"username": m.user.username, "role": None, "inherited": None})
        row["role"] = m.role
    return sorted(rows.values(), key=lambda r: r["username"])
