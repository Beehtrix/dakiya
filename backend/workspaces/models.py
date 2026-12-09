from django.conf import settings
from django.db import models
from django.db.models import Q


class Role(models.TextChoices):
    VIEWER = "viewer", "Viewer"
    EDITOR = "editor", "Editor"
    ADMIN = "admin", "Admin"


class HttpMethod(models.TextChoices):
    GET = "GET", "GET"
    POST = "POST", "POST"
    PUT = "PUT", "PUT"
    PATCH = "PATCH", "PATCH"
    DELETE = "DELETE", "DELETE"
    HEAD = "HEAD", "HEAD"
    OPTIONS = "OPTIONS", "OPTIONS"


class BodyType(models.TextChoices):
    NONE = "none", "None"
    RAW = "raw", "Raw"
    FORM_DATA = "form-data", "Form data"
    URLENCODED = "x-www-form-urlencoded", "x-www-form-urlencoded"
    BINARY = "binary", "Binary"


class AuthType(models.TextChoices):
    NONE = "none", "No auth"
    BASIC = "basic", "Basic"
    BEARER = "bearer", "Bearer token"
    API_KEY = "api-key", "API key"


class TimestampedModel(models.Model):
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class Workspace(TimestampedModel):
    name = models.CharField(max_length=120)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_workspaces",
    )

    class Meta:
        ordering = ["name"]

    def __str__(self) -> str:
        return self.name


class WorkspaceMember(TimestampedModel):
    workspace = models.ForeignKey(Workspace, on_delete=models.CASCADE, related_name="members")
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="workspace_memberships"
    )
    role = models.CharField(max_length=10, choices=Role.choices, default=Role.VIEWER)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["workspace", "user"], name="uniq_workspace_member"),
        ]

    def __str__(self) -> str:
        return f"{self.user} @ {self.workspace} ({self.role})"


class Collection(TimestampedModel):
    workspace = models.ForeignKey(Workspace, on_delete=models.CASCADE, related_name="collections")
    name = models.CharField(max_length=200)
    description = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_collections",
    )

    class Meta:
        ordering = ["name"]
        indexes = [models.Index(fields=["workspace", "name"])]

    def __str__(self) -> str:
        return self.name


class CollectionMember(TimestampedModel):
    """Direct share of a single collection with a user, without giving access to the whole workspace."""

    collection = models.ForeignKey(Collection, on_delete=models.CASCADE, related_name="members")
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="collection_memberships"
    )
    role = models.CharField(max_length=10, choices=Role.choices, default=Role.VIEWER)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["collection", "user"], name="uniq_collection_member"),
        ]


class Folder(TimestampedModel):
    collection = models.ForeignKey(Collection, on_delete=models.CASCADE, related_name="folders")
    parent = models.ForeignKey(
        "self", on_delete=models.CASCADE, null=True, blank=True, related_name="children"
    )
    name = models.CharField(max_length=200)
    position = models.PositiveIntegerField(default=0)

    class Meta:
        ordering = ["position", "name"]

    def __str__(self) -> str:
        return self.name


class ApiRequest(TimestampedModel):
    collection = models.ForeignKey(Collection, on_delete=models.CASCADE, related_name="requests")
    folder = models.ForeignKey(
        Folder, on_delete=models.CASCADE, null=True, blank=True, related_name="requests"
    )
    name = models.CharField(max_length=200)
    method = models.CharField(max_length=10, choices=HttpMethod.choices, default=HttpMethod.GET)
    # Blank is allowed: a new request starts empty, as in Postman.
    url = models.TextField(blank=True)
    # Rows look like {"key": "...", "value": "...", "enabled": true}.
    params = models.JSONField(default=list, blank=True)
    headers = models.JSONField(default=list, blank=True)
    body_type = models.CharField(max_length=32, choices=BodyType.choices, default=BodyType.NONE)
    body_raw = models.TextField(blank=True)
    # Rows for form-data and x-www-form-urlencoded bodies, same shape as params.
    body_fields = models.JSONField(default=list, blank=True)
    auth_type = models.CharField(max_length=16, choices=AuthType.choices, default=AuthType.NONE)
    # TODO: encrypt secret values at rest before this field holds real credentials.
    auth_config = models.JSONField(default=dict, blank=True)
    position = models.PositiveIntegerField(default=0)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_requests",
    )

    class Meta:
        ordering = ["position", "name"]

    def __str__(self) -> str:
        return f"{self.method} {self.name}"


class Environment(TimestampedModel):
    workspace = models.ForeignKey(Workspace, on_delete=models.CASCADE, related_name="environments")
    name = models.CharField(max_length=120)

    class Meta:
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(fields=["workspace", "name"], name="uniq_environment_name"),
        ]

    def __str__(self) -> str:
        return self.name


class Variable(TimestampedModel):
    """A variable belongs to exactly one scope: an environment or a collection."""

    environment = models.ForeignKey(
        Environment, on_delete=models.CASCADE, null=True, blank=True, related_name="variables"
    )
    collection = models.ForeignKey(
        Collection, on_delete=models.CASCADE, null=True, blank=True, related_name="variables"
    )
    key = models.CharField(max_length=255)
    value = models.TextField(blank=True)
    # TODO: encrypt values where is_secret is true.
    is_secret = models.BooleanField(default=False)

    class Meta:
        ordering = ["key"]
        constraints = [
            models.CheckConstraint(
                condition=(
                    Q(environment__isnull=False, collection__isnull=True)
                    | Q(environment__isnull=True, collection__isnull=False)
                ),
                name="variable_has_exactly_one_scope",
            ),
            models.UniqueConstraint(
                fields=["environment", "key"], name="uniq_variable_environment_key"
            ),
            models.UniqueConstraint(
                fields=["collection", "key"], name="uniq_variable_collection_key"
            ),
        ]

    def __str__(self) -> str:
        return self.key


class SavedResponse(TimestampedModel):
    """A response saved on a request, with the request as it was sent (Postman calls these examples).

    The snapshot keeps method, URL, params, headers, body and auth type. It never keeps auth
    credentials, so saving a response cannot copy a token into another record.
    """

    request = models.ForeignKey(ApiRequest, on_delete=models.CASCADE, related_name="saved_responses")
    name = models.CharField(max_length=200)
    request_snapshot = models.JSONField(default=dict, blank=True)
    status = models.PositiveSmallIntegerField()
    status_text = models.CharField(max_length=100, blank=True)
    headers = models.JSONField(default=list, blank=True)
    body = models.TextField(blank=True)
    duration_ms = models.PositiveIntegerField(default=0)
    size_bytes = models.PositiveBigIntegerField(default=0)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="saved_responses",
    )

    class Meta:
        ordering = ["created_at", "id"]

    def __str__(self) -> str:
        return self.name
