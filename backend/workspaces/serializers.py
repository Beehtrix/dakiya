from django.contrib.auth import get_user_model
from rest_framework import serializers

from . import permissions
from .models import (
    ApiRequest,
    Collection,
    CollectionMember,
    Environment,
    Folder,
    SavedResponse,
    Variable,
    Workspace,
    WorkspaceMember,
)

User = get_user_model()
SECRET_MASK = "********"
NON_SECRET_AUTH_KEYS = frozenset({"username", "in", "add_to", "prefix", "type"})
KV_FIELDS = ("key", "value", "enabled")
FILE_ROW_FIELDS = ("type", "src")
MAX_FILE_PATH = 1024


def _effective_role(role):
    return role.value if role else None


class WorkspaceSerializer(serializers.ModelSerializer):
    role = serializers.SerializerMethodField()
    shared_only = serializers.SerializerMethodField()

    class Meta:
        model = Workspace
        fields = ["id", "name", "visibility", "role", "shared_only", "created_at", "updated_at"]
        read_only_fields = ["created_at", "updated_at"]

    def get_role(self, obj):
        return _effective_role(permissions.workspace_role(self.context["request"].user, obj.id))

    def get_shared_only(self, obj):
        """Not a member: only some of its collections are shared with the user."""
        return permissions.workspace_role(self.context["request"].user, obj.id) is None


class ScopedUsernameField(serializers.SlugRelatedField):
    """Scopes user lookups to active beta testers when the caller is a beta tester."""

    def get_queryset(self):
        queryset = super().get_queryset()
        request = self.context.get("request")
        user = getattr(request, "user", None)
        if user is not None and getattr(user, "is_authenticated", False) and getattr(user, "is_beta", False):
            return queryset.filter(is_active=True, is_beta=True)
        return queryset


class WorkspaceMemberSerializer(serializers.ModelSerializer):
    username = ScopedUsernameField(slug_field="username", source="user", queryset=User.objects.all())

    class Meta:
        model = WorkspaceMember
        fields = ["id", "workspace", "username", "role"]

    def validate(self, attrs):
        if self.instance and "workspace" in attrs and attrs["workspace"].id != self.instance.workspace_id:
            raise serializers.ValidationError({"workspace": "A membership cannot move to another workspace."})
        workspace = attrs.get("workspace", getattr(self.instance, "workspace", None))
        user = attrs.get("user", getattr(self.instance, "user", None))
        clash = WorkspaceMember.objects.filter(workspace=workspace, user=user)
        if self.instance:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError("This user is already a member of the workspace.")
        return attrs


class CollectionSerializer(serializers.ModelSerializer):
    role = serializers.SerializerMethodField()
    created_by = serializers.SerializerMethodField()

    class Meta:
        model = Collection
        fields = ["id", "workspace", "name", "description", "role", "created_by", "created_at", "updated_at"]
        read_only_fields = ["created_at", "updated_at"]

    def get_role(self, obj):
        return _effective_role(permissions.collection_role(self.context["request"].user, obj))

    def get_created_by(self, obj):
        return obj.created_by.username if obj.created_by else None


class CollectionMemberSerializer(serializers.ModelSerializer):
    username = ScopedUsernameField(slug_field="username", source="user", queryset=User.objects.all())

    class Meta:
        model = CollectionMember
        fields = ["id", "collection", "username", "role"]

    def validate(self, attrs):
        if self.instance and "collection" in attrs and attrs["collection"].id != self.instance.collection_id:
            raise serializers.ValidationError({"collection": "A share cannot move to another collection."})
        collection = attrs.get("collection", getattr(self.instance, "collection", None))
        user = attrs.get("user", getattr(self.instance, "user", None))
        clash = CollectionMember.objects.filter(collection=collection, user=user)
        if self.instance:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError("This user already has a share on the collection.")
        return attrs


class FolderSerializer(serializers.ModelSerializer):
    class Meta:
        model = Folder
        fields = ["id", "collection", "parent", "name", "position"]

    def validate(self, attrs):
        if self.instance and "collection" in attrs and attrs["collection"].id != self.instance.collection_id:
            raise serializers.ValidationError({"collection": "A folder cannot move to another collection."})
        collection = attrs.get("collection", getattr(self.instance, "collection", None))
        parent = attrs.get("parent")
        if parent and parent.collection_id != collection.id:
            raise serializers.ValidationError({"parent": "Parent folder belongs to another collection."})
        if parent and self.instance:
            # Walk up from the new parent: meeting this folder means the move would make a loop.
            node = parent
            while node is not None:
                if node.pk == self.instance.pk:
                    raise serializers.ValidationError({"parent": "A folder cannot go inside itself."})
                node = node.parent
        return attrs


def _validate_kv_list(value, field_name):
    if not isinstance(value, list):
        raise serializers.ValidationError(f"{field_name} must be a list.")
    for row in value:
        if not isinstance(row, dict) or not {"key", "value"} <= row.keys():
            raise serializers.ValidationError(f"Each {field_name} row needs 'key' and 'value'.")
        allowed = set(KV_FIELDS) | (set(FILE_ROW_FIELDS) if field_name == "body_fields" else set())
        unknown = set(row) - allowed
        if unknown:
            raise serializers.ValidationError(f"Unknown fields in {field_name}: {', '.join(sorted(unknown))}.")
        if field_name == "body_fields":
            _validate_file_row(row)
    return value


def _validate_file_row(row):
    """Form-data rows may be files. src is the file's path on the computer that chose it;
    the desktop app only reads files the user picked there."""
    kind = row.get("type", "text")
    if kind not in ("text", "file"):
        raise serializers.ValidationError("Form-data row type must be 'text' or 'file'.")
    src = row.get("src", "")
    if not isinstance(src, str) or len(src) > MAX_FILE_PATH:
        raise serializers.ValidationError(f"File path must be text of at most {MAX_FILE_PATH} characters.")
    if src and kind != "file":
        raise serializers.ValidationError("Only file rows can have a file path.")


# Raw bodies are stored in the database. Files (Binary, form-data) are read on the user's computer
# when sending and are limited there (100 MB), not here.
MAX_RAW_BODY_BYTES = 25 * 1024 * 1024


class ApiRequestSerializer(serializers.ModelSerializer):
    class Meta:
        model = ApiRequest
        fields = [
            "id",
            "collection",
            "folder",
            "name",
            "method",
            "url",
            "params",
            "headers",
            "body_type",
            "body_raw",
            "body_fields",
            "auth_type",
            "auth_config",
            "position",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at"]

    def validate_params(self, value):
        return _validate_kv_list(value, "params")

    def validate_headers(self, value):
        return _validate_kv_list(value, "headers")

    def validate_body_fields(self, value):
        return _validate_kv_list(value, "body_fields")

    def validate_body_raw(self, value):
        if len(value.encode("utf-8")) > MAX_RAW_BODY_BYTES:
            raise serializers.ValidationError(
                f"A raw body can be at most {MAX_RAW_BODY_BYTES // (1024 * 1024)} MB. Send larger files as a Binary body."
            )
        return value

    def validate_auth_config(self, value):
        if not isinstance(value, dict):
            raise serializers.ValidationError("auth_config must be an object.")
        return value

    def to_representation(self, instance):
        data = super().to_representation(instance)
        request = self.context.get("request")
        can_edit = bool(request) and permissions.can_edit_collection(request.user, instance.collection)
        if not can_edit:
            cfg = data.get("auth_config")
            if not isinstance(cfg, dict):
                data["auth_config"] = {}
            else:
                data["auth_config"] = {
                    k: (SECRET_MASK if v and k.lower() not in NON_SECRET_AUTH_KEYS else v)
                    for k, v in cfg.items()
                }
        return data

    def validate(self, attrs):
        collection = attrs.get("collection", getattr(self.instance, "collection", None))
        folder = attrs.get("folder", getattr(self.instance, "folder", None))
        if folder and folder.collection_id != collection.id:
            raise serializers.ValidationError({"folder": "Folder belongs to another collection."})
        return attrs


class EnvironmentSerializer(serializers.ModelSerializer):
    class Meta:
        model = Environment
        fields = ["id", "workspace", "name", "created_at", "updated_at"]
        read_only_fields = ["created_at", "updated_at"]

    def validate(self, attrs):
        workspace = attrs.get("workspace", getattr(self.instance, "workspace", None))
        name = attrs.get("name", getattr(self.instance, "name", None))
        clash = Environment.objects.filter(workspace=workspace, name=name)
        if self.instance:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError({"name": "An environment with this name already exists."})
        return attrs


class VariableSerializer(serializers.ModelSerializer):
    class Meta:
        model = Variable
        fields = ["id", "environment", "collection", "key", "value", "is_secret"]

    def _can_read_secret(self, instance):
        # Only people who can edit the scope see the real value of a secret. Viewers get the mask.
        user = self.context["request"].user
        if instance.environment_id:
            return permissions.can_edit_workspace_content(user, instance.environment.workspace_id)
        return permissions.can_edit_collection(user, instance.collection)

    def to_representation(self, instance):
        data = super().to_representation(instance)
        if instance.is_secret and data.get("value") and not self._can_read_secret(instance):
            data["value"] = SECRET_MASK
        return data

    def validate(self, attrs):
        environment = attrs.get("environment", getattr(self.instance, "environment", None))
        collection = attrs.get("collection", getattr(self.instance, "collection", None))
        if bool(environment) == bool(collection):
            raise serializers.ValidationError("Set exactly one of 'environment' or 'collection'.")

        key = attrs.get("key", getattr(self.instance, "key", None))
        clash = Variable.objects.filter(key=key)
        clash = clash.filter(environment=environment) if environment else clash.filter(collection=collection)
        if self.instance:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError({"key": "A variable with this key already exists in this scope."})

        # Editing a secret without changing it: keep the stored value rather than saving the mask.
        if self.instance and attrs.get("value") == SECRET_MASK and self.instance.is_secret:
            attrs.pop("value")
        return attrs


SNAPSHOT_FIELDS = ("method", "url", "params", "headers", "body_type", "body_raw", "body_fields", "auth_type")
MAX_SAVED_BODY = 5 * 1024 * 1024  # characters


class SavedResponseListSerializer(serializers.ModelSerializer):
    """Light rows for the sidebar: no body or headers."""

    class Meta:
        model = SavedResponse
        fields = ["id", "request", "name", "status", "created_at"]


class SavedResponseSerializer(serializers.ModelSerializer):
    created_by = serializers.SerializerMethodField()

    class Meta:
        model = SavedResponse
        fields = [
            "id",
            "request",
            "name",
            "request_snapshot",
            "status",
            "status_text",
            "headers",
            "body",
            "duration_ms",
            "size_bytes",
            "created_by",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at"]

    def get_created_by(self, obj):
        return obj.created_by.username if obj.created_by else None

    def validate_request(self, value):
        if self.instance and value.pk != self.instance.request_id:
            raise serializers.ValidationError("A saved response cannot move to another request.")
        return value

    def validate_status(self, value):
        if not 100 <= value <= 599:
            raise serializers.ValidationError("Status must be between 100 and 599.")
        return value

    def validate_headers(self, value):
        return _validate_kv_list(value, "headers")

    def validate_body(self, value):
        if len(value) > MAX_SAVED_BODY:
            raise serializers.ValidationError("Response body is too large to save (limit 5 MB).")
        return value

    def validate_request_snapshot(self, value):
        if not isinstance(value, dict):
            raise serializers.ValidationError("Must be an object.")
        unknown = set(value) - set(SNAPSHOT_FIELDS)
        if unknown:
            # auth_config is rejected on purpose: credentials are never stored in a snapshot.
            raise serializers.ValidationError(f"Unknown fields: {', '.join(sorted(unknown))}.")
        for field in ("params", "headers", "body_fields"):
            if field in value:
                _validate_kv_list(value[field], f"request_snapshot.{field}")
        return value
