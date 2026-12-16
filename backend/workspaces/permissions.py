"""Access rules for workspaces and collections.

Effective role on a collection = the higher of:
  - the user's role on the collection's workspace (inherited), and
  - the user's direct role on the collection (CollectionMember).
"""

from django.db.models import Q

from .models import Collection, CollectionMember, Role, Visibility, Workspace, WorkspaceMember

ROLE_RANK = {Role.VIEWER: 1, Role.EDITOR: 2, Role.ADMIN: 3}


def _as_role(value: str | None) -> Role | None:
    return Role(value) if value else None


def workspace_role(user, workspace_id: int) -> Role | None:
    if not user.is_authenticated:
        return None
    value = (
        WorkspaceMember.objects.filter(workspace_id=workspace_id, user=user)
        .values_list("role", flat=True)
        .first()
    )
    role = _as_role(value)
    if role is None or role == Role.VIEWER:
        # Public workspaces are the company's: beta testers never get them.
        if not user.is_beta and Workspace.objects.filter(pk=workspace_id, visibility=Visibility.PUBLIC).exists():
            return Role.EDITOR
    return role


def collection_role(user, collection: Collection) -> Role | None:
    if not user.is_authenticated:
        return None
    inherited = workspace_role(user, collection.workspace_id)
    direct = _as_role(
        CollectionMember.objects.filter(collection=collection, user=user)
        .values_list("role", flat=True)
        .first()
    )
    roles = [role for role in (inherited, direct) if role is not None]
    return max(roles, key=ROLE_RANK.__getitem__, default=None)


def require_can_grant_to(actor, target) -> None:
    """Beta testers may share only with other beta testers, so they can neither reach nor probe
    the company's people. Raised for anything else."""
    from rest_framework.exceptions import PermissionDenied

    if actor.is_beta and not target.is_beta:
        raise PermissionDenied("Beta testers can share only with other beta testers.")


def has_at_least(role: Role | None, minimum: Role) -> bool:
    return role is not None and ROLE_RANK[role] >= ROLE_RANK[minimum]


def visible_workspaces(user):
    """Workspaces the user is a member of, and public ones. Collection-only shares do not reveal the workspace."""
    query = Q(members__user=user)
    if not user.is_beta:
        query |= Q(visibility=Visibility.PUBLIC)
    return Workspace.objects.filter(query).distinct()


def listed_workspaces(user):
    """Workspaces shown in the user's workspace list: those they are a member of, and those
    holding a collection shared with them directly. The second kind only reveals the
    workspace's name and the shared collections; members and environments stay hidden."""
    query = Q(members__user=user) | Q(collections__members__user=user)
    if not user.is_beta:
        query |= Q(visibility=Visibility.PUBLIC)
    return Workspace.objects.filter(query).distinct()


def accessible_collections(user):
    """Collections reachable through workspace membership or a direct share."""
    query = Q(workspace__members__user=user) | Q(members__user=user)
    if not user.is_beta:
        query |= Q(workspace__visibility=Visibility.PUBLIC)
    return Collection.objects.filter(query).distinct()


def can_view_workspace(user, workspace_id: int) -> bool:
    return workspace_role(user, workspace_id) is not None


def can_edit_workspace_content(user, workspace_id: int) -> bool:
    """Create collections and environments in a workspace."""
    return has_at_least(workspace_role(user, workspace_id), Role.EDITOR)


def can_manage_workspace(user, workspace_id: int) -> bool:
    """Manage members and delete the workspace."""
    return has_at_least(workspace_role(user, workspace_id), Role.ADMIN)


def can_view_collection(user, collection: Collection) -> bool:
    return has_at_least(collection_role(user, collection), Role.VIEWER)


def can_edit_collection(user, collection: Collection) -> bool:
    return has_at_least(collection_role(user, collection), Role.EDITOR)


def can_manage_collection(user, collection: Collection) -> bool:
    return has_at_least(collection_role(user, collection), Role.ADMIN)
