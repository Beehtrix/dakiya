"""Access rules for workspaces and collections.

Effective role on a collection = the higher of:
  - the user's role on the collection's workspace (inherited), and
  - the user's direct role on the collection (CollectionMember).
"""

from .models import Collection, CollectionMember, Role, WorkspaceMember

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
    return _as_role(value)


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


def has_at_least(role: Role | None, minimum: Role) -> bool:
    return role is not None and ROLE_RANK[role] >= ROLE_RANK[minimum]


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
