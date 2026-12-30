from django.db import transaction
from django.db.models import Q
from rest_framework import viewsets
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError

from accounts.admin_api import audit

from . import permissions, presence, sharing
from .models import (
    ApiRequest,
    Collection,
    CollectionMember,
    Environment,
    Folder,
    Role,
    SavedResponse,
    Variable,
    Visibility,
    Workspace,
    WorkspaceMember,
)
from .serializers import (
    ApiRequestSerializer,
    CollectionMemberSerializer,
    CollectionSerializer,
    EnvironmentSerializer,
    FolderSerializer,
    SavedResponseListSerializer,
    SavedResponseSerializer,
    VariableSerializer,
    WorkspaceMemberSerializer,
    WorkspaceSerializer,
)


# Outside testers may create this many workspaces of their own.
BETA_WORKSPACE_LIMIT = 10


def _filter_by_query(queryset, request, param, field):
    value = request.query_params.get(param)
    return queryset.filter(**{field: value}) if value else queryset


class WorkspaceViewSet(viewsets.ModelViewSet):
    serializer_class = WorkspaceSerializer

    def get_queryset(self):
        return permissions.listed_workspaces(self.request.user).order_by("name")

    @transaction.atomic
    def perform_create(self, serializer):
        user = self.request.user
        if user.is_beta:
            if serializer.validated_data.get("visibility") == Visibility.PUBLIC:
                raise PermissionDenied("Beta testers cannot make workspaces public.")
            if Workspace.objects.filter(created_by=user).count() >= BETA_WORKSPACE_LIMIT:
                raise ValidationError({"detail": f"Beta testers can create up to {BETA_WORKSPACE_LIMIT} workspaces."})
        workspace = serializer.save(created_by=self.request.user)
        # The creator becomes the first admin, so the workspace is never left without one.
        WorkspaceMember.objects.create(workspace=workspace, user=self.request.user, role=Role.ADMIN)

    def perform_update(self, serializer):
        self._require_admin(serializer.instance)
        if self.request.user.is_beta and serializer.validated_data.get("visibility") == Visibility.PUBLIC:
            raise PermissionDenied("Beta testers cannot make workspaces public.")
        before = serializer.instance.visibility
        old_name = serializer.instance.name
        workspace = serializer.save()
        if workspace.visibility != before:
            audit(self.request, "workspace.visibility", workspace.name, {"visibility": workspace.visibility})
        if workspace.name != old_name:
            audit(self.request, "workspace.rename", workspace.name, {"from": old_name})

    @transaction.atomic
    def perform_destroy(self, instance):
        self._require_admin(instance)
        audit(self.request, "workspace.delete", instance.name, {"id": instance.id})
        instance.delete()

    def _require_admin(self, workspace):
        if not permissions.can_manage_workspace(self.request.user, workspace.id):
            raise PermissionDenied("Admin role required on this workspace.")

    @action(detail=False, methods=["post"], url_path="visibility")
    def set_visibility(self, request):
        """Make several workspaces public or private at once. Needs admin on every one of them;
        all or nothing. Body: {"ids": [...], "visibility": "public" | "private"}."""
        ids = request.data.get("ids")
        value = request.data.get("visibility")
        if request.user.is_beta and value == Visibility.PUBLIC:
            raise PermissionDenied("Beta testers cannot make workspaces public.")
        if value not in Visibility.values:
            raise ValidationError({"visibility": "Must be 'public' or 'private'."})
        if not isinstance(ids, list) or not ids or len(ids) > 500 or not all(
            isinstance(i, int) and not isinstance(i, bool) for i in ids
        ):
            raise ValidationError({"ids": "Give 1 to 500 workspace ids."})
        with transaction.atomic():
            workspaces = list(Workspace.objects.select_for_update().filter(pk__in=ids).order_by("id"))
            if len(workspaces) != len(set(ids)):
                raise NotFound("Some workspaces do not exist.")
            if not all(permissions.can_manage_workspace(request.user, w.id) for w in workspaces):
                raise PermissionDenied("Admin role required on all selected workspaces.")
            changed = [w for w in workspaces if w.visibility != value]
            Workspace.objects.filter(pk__in=[w.id for w in changed]).update(visibility=value)
            audit(request, "workspace.visibility", f"{len(changed)} workspaces", {"visibility": value, "ids": [w.id for w in changed][:50]})
        return Response({"changed": len(changed), "visibility": value})

    @action(detail=True, methods=["get", "post"])
    def access(self, request, pk=None):
        """Who has access; POST shares with several people at once (see sharing.py)."""
        workspace = self.get_object()
        if permissions.workspace_role(request.user, workspace.id) is None:
            # Listed only through a shared collection: the member list stays private.
            raise NotFound()
        if request.method == "POST":
            sharing.apply_share(
                request,
                member_model=WorkspaceMember,
                parent_field="workspace",
                parent=workspace,
                actor_role=permissions.workspace_role(request.user, workspace.id),
                label=f"workspace {workspace.name}",
            )
        return Response(sharing.workspace_access(workspace))

    @action(detail=True, methods=["get", "post", "delete"])
    def presence(self, request, pk=None):
        """Heartbeat and who else is online (see presence.py)."""
        workspace = self.get_object()
        if request.method == "DELETE":
            presence.leave(request.user, workspace)
            return Response(status=204)
        if request.method == "POST":
            presence.beat(request.user, workspace)
        return Response(presence.online(request.user, workspace))


class WorkspaceMemberViewSet(viewsets.ModelViewSet):
    serializer_class = WorkspaceMemberSerializer

    def get_queryset(self):
        visible = permissions.visible_workspaces(self.request.user)
        queryset = WorkspaceMember.objects.filter(workspace__in=visible).select_related("user", "workspace")
        return _filter_by_query(queryset, self.request, "workspace", "workspace_id")

    def perform_create(self, serializer):
        self._require_admin(serializer.validated_data["workspace"].id)
        permissions.require_can_grant_to(self.request.user, serializer.validated_data["user"])
        serializer.save()

    @transaction.atomic
    def perform_update(self, serializer):
        member = serializer.instance
        Workspace.objects.select_for_update().get(pk=member.workspace_id)
        member.refresh_from_db(fields=["role"])
        self._require_admin(member.workspace_id)
        permissions.require_can_grant_to(self.request.user, serializer.validated_data.get("user", member.user))
        new_role = serializer.validated_data.get("role", member.role)
        if member.role == Role.ADMIN and new_role != Role.ADMIN:
            self._ensure_another_admin(member)
        serializer.save()

    @transaction.atomic
    def perform_destroy(self, instance):
        Workspace.objects.select_for_update().get(pk=instance.workspace_id)
        instance.refresh_from_db(fields=["role"])
        self._require_admin(instance.workspace_id)
        if instance.role == Role.ADMIN:
            self._ensure_another_admin(instance)
        instance.delete()

    def _require_admin(self, workspace_id):
        if not permissions.can_manage_workspace(self.request.user, workspace_id):
            raise PermissionDenied("Admin role required on this workspace.")

    def _ensure_another_admin(self, member):
        others = WorkspaceMember.objects.filter(workspace_id=member.workspace_id, role=Role.ADMIN).exclude(pk=member.pk)
        if not others.exists():
            raise ValidationError("A workspace must keep at least one admin.")


class CollectionViewSet(viewsets.ModelViewSet):
    serializer_class = CollectionSerializer

    def get_queryset(self):
        queryset = permissions.accessible_collections(self.request.user).select_related("workspace", "created_by")
        return _filter_by_query(queryset, self.request, "workspace", "workspace_id").order_by("name")

    def perform_create(self, serializer):
        workspace = serializer.validated_data["workspace"]
        if not permissions.can_edit_workspace_content(self.request.user, workspace.id):
            raise PermissionDenied("Editor role required on this workspace.")
        serializer.save(created_by=self.request.user)

    def perform_update(self, serializer):
        collection = serializer.instance
        target = serializer.validated_data.get("workspace")
        if target and target.id != collection.workspace_id:
            raise ValidationError({"workspace": "Moving a collection to another workspace is not supported yet."})
        self._require_manage(collection)
        serializer.save()

    def perform_destroy(self, instance):
        self._require_manage(instance)
        instance.delete()

    def _require_manage(self, collection):
        if not permissions.can_manage_collection(self.request.user, collection):
            raise PermissionDenied("Admin role required on this collection.")

    @action(detail=True, methods=["get", "post"])
    def access(self, request, pk=None):
        """Who has access, direct or through the workspace; POST shares (see sharing.py)."""
        collection = self.get_object()
        if request.method == "POST":
            sharing.apply_share(
                request,
                member_model=CollectionMember,
                parent_field="collection",
                parent=collection,
                actor_role=permissions.collection_role(request.user, collection),
                label=f"collection {collection.name}",
            )
        return Response(sharing.collection_access(collection))


class CollectionMemberViewSet(viewsets.ModelViewSet):
    serializer_class = CollectionMemberSerializer

    def get_queryset(self):
        reachable = permissions.accessible_collections(self.request.user)
        queryset = CollectionMember.objects.filter(collection__in=reachable).select_related("user", "collection")
        return _filter_by_query(queryset, self.request, "collection", "collection_id")

    def perform_create(self, serializer):
        self._require_manage(serializer.validated_data["collection"])
        permissions.require_can_grant_to(self.request.user, serializer.validated_data["user"])
        serializer.save()

    def perform_update(self, serializer):
        self._require_manage(serializer.instance.collection)
        permissions.require_can_grant_to(
            self.request.user, serializer.validated_data.get("user", serializer.instance.user)
        )
        serializer.save()

    def perform_destroy(self, instance):
        self._require_manage(instance.collection)
        instance.delete()

    def _require_manage(self, collection):
        if not permissions.can_manage_collection(self.request.user, collection):
            raise PermissionDenied("Admin role required on this collection.")


class CollectionScopedViewSet(viewsets.ModelViewSet):
    """Base for resources that belong to a collection (folders and requests)."""

    model = None

    def get_queryset(self):
        reachable = permissions.accessible_collections(self.request.user)
        queryset = self.model.objects.filter(collection__in=reachable)
        return _filter_by_query(queryset, self.request, "collection", "collection_id")

    def extra_save_kwargs(self):
        return {}

    def perform_create(self, serializer):
        self._require_edit(serializer.validated_data["collection"])
        serializer.save(**self.extra_save_kwargs())

    def perform_update(self, serializer):
        self._require_edit(serializer.instance.collection)
        target = serializer.validated_data.get("collection")
        if target and target.id != serializer.instance.collection_id:
            self._require_edit(target)
        serializer.save()

    def perform_destroy(self, instance):
        self._require_edit(instance.collection)
        instance.delete()

    def _require_edit(self, collection):
        if not permissions.can_edit_collection(self.request.user, collection):
            raise PermissionDenied("Editor role required on this collection.")


class FolderViewSet(CollectionScopedViewSet):
    model = Folder
    serializer_class = FolderSerializer


class ApiRequestViewSet(CollectionScopedViewSet):
    model = ApiRequest
    serializer_class = ApiRequestSerializer

    def extra_save_kwargs(self):
        return {"created_by": self.request.user}


class SavedResponseViewSet(viewsets.ModelViewSet):
    """Responses saved on requests. Readable with the request; writable with editor access."""

    def get_queryset(self):
        reachable = permissions.accessible_collections(self.request.user)
        queryset = SavedResponse.objects.filter(request__collection__in=reachable).select_related(
            "request", "created_by"
        )
        queryset = _filter_by_query(queryset, self.request, "request", "request_id")
        return _filter_by_query(queryset, self.request, "collection", "request__collection_id")

    def get_serializer_class(self):
        return SavedResponseListSerializer if self.action == "list" else SavedResponseSerializer

    def perform_create(self, serializer):
        self._require_edit(serializer.validated_data["request"].collection)
        serializer.save(created_by=self.request.user)

    def perform_update(self, serializer):
        self._require_edit(serializer.instance.request.collection)
        serializer.save()

    def perform_destroy(self, instance):
        self._require_edit(instance.request.collection)
        instance.delete()

    def _require_edit(self, collection):
        if not permissions.can_edit_collection(self.request.user, collection):
            raise PermissionDenied("Editor role required on this collection.")


class EnvironmentViewSet(viewsets.ModelViewSet):
    serializer_class = EnvironmentSerializer

    def get_queryset(self):
        visible = permissions.visible_workspaces(self.request.user)
        queryset = Environment.objects.filter(workspace__in=visible)
        return _filter_by_query(queryset, self.request, "workspace", "workspace_id").order_by("name")

    def perform_create(self, serializer):
        self._require_edit(serializer.validated_data["workspace"].id)
        serializer.save()

    def perform_update(self, serializer):
        self._require_edit(serializer.instance.workspace_id)
        target = serializer.validated_data.get("workspace")
        if target and target.id != serializer.instance.workspace_id:
            raise ValidationError({"workspace": "Moving an environment to another workspace is not supported."})
        serializer.save()

    def perform_destroy(self, instance):
        self._require_edit(instance.workspace_id)
        instance.delete()

    def _require_edit(self, workspace_id):
        if not permissions.can_edit_workspace_content(self.request.user, workspace_id):
            raise PermissionDenied("Editor role required on this workspace.")


class VariableViewSet(viewsets.ModelViewSet):
    serializer_class = VariableSerializer

    def get_queryset(self):
        user = self.request.user
        queryset = Variable.objects.filter(
            Q(environment__workspace__in=permissions.visible_workspaces(user))
            | Q(collection__in=permissions.accessible_collections(user))
        )
        queryset = _filter_by_query(queryset, self.request, "environment", "environment_id")
        return _filter_by_query(queryset, self.request, "collection", "collection_id")

    def _require_edit_scope(self, environment=None, collection=None):
        user = self.request.user
        if environment is not None:
            allowed = permissions.can_edit_workspace_content(user, environment.workspace_id)
        else:
            allowed = permissions.can_edit_collection(user, collection)
        if not allowed:
            raise PermissionDenied("Editor role required for this variable's scope.")

    def perform_create(self, serializer):
        self._require_edit_scope(
            environment=serializer.validated_data.get("environment"),
            collection=serializer.validated_data.get("collection"),
        )
        serializer.save()

    def perform_update(self, serializer):
        instance = serializer.instance
        self._require_edit_scope(environment=instance.environment, collection=instance.collection)
        new_env = serializer.validated_data.get("environment")
        new_col = serializer.validated_data.get("collection")
        if new_env or new_col:
            self._require_edit_scope(environment=new_env, collection=new_col)
        serializer.save()

    def perform_destroy(self, instance):
        self._require_edit_scope(environment=instance.environment, collection=instance.collection)
        instance.delete()
