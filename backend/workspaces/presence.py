"""Who else has a workspace open.

    POST   /api/workspaces/<id>/presence/   heartbeat; returns the others online
    GET    /api/workspaces/<id>/presence/   the others online
    DELETE /api/workspaces/<id>/presence/   leaving (switching workspace, signing out)

Only workspace members see who is online. Someone who reaches the workspace through a shared
collection is recorded (members see them as a guest) but gets an empty list, as they cannot
see the member list either.
"""

from datetime import timedelta

from django.utils import timezone

from analytics.usage import hour_of, record_active

from . import permissions
from .models import WorkspaceMember, WorkspacePresence

HEARTBEAT_SECONDS = 30
PRESENCE_TTL = timedelta(seconds=75)
PRUNE_AFTER = timedelta(days=1)


def beat(user, workspace):
    now = timezone.now()
    previous = WorkspacePresence.objects.filter(workspace=workspace, user=user).values_list("seen_at", flat=True).first()
    WorkspacePresence.objects.update_or_create(workspace=workspace, user=user, defaults={"seen_at": now})
    # One "active" event for analytics when someone arrives, comes back, or the hour changes.
    if previous is None or now - previous > PRESENCE_TTL or hour_of(previous) != hour_of(now):
        record_active(user, workspace.id)
    WorkspacePresence.objects.filter(seen_at__lt=now - PRUNE_AFTER).delete()


def leave(user, workspace):
    WorkspacePresence.objects.filter(workspace=workspace, user=user).delete()


def online(user, workspace):
    if permissions.workspace_role(user, workspace.id) is None:
        return []
    rows = (
        WorkspacePresence.objects.filter(workspace=workspace, seen_at__gte=timezone.now() - PRESENCE_TTL)
        .exclude(user=user)
        .select_related("user")
        .order_by("user__first_name", "user__username")
    )
    roles = dict(
        WorkspaceMember.objects.filter(workspace=workspace, user__in=[r.user for r in rows]).values_list(
            "user_id", "role"
        )
    )
    return [
        {
            "username": r.user.username,
            "display_name": r.user.first_name or r.user.username,
            "role": roles.get(r.user_id, "guest"),
        }
        for r in rows
        if r.user.is_active
    ]
