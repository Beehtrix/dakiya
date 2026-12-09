from django.contrib import admin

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


class WorkspaceMemberInline(admin.TabularInline):
    model = WorkspaceMember
    extra = 0


class CollectionMemberInline(admin.TabularInline):
    model = CollectionMember
    extra = 0


@admin.register(Workspace)
class WorkspaceAdmin(admin.ModelAdmin):
    list_display = ("name", "created_by", "created_at")
    search_fields = ("name",)
    inlines = [WorkspaceMemberInline]


@admin.register(Collection)
class CollectionAdmin(admin.ModelAdmin):
    list_display = ("name", "workspace", "created_by", "created_at")
    list_filter = ("workspace",)
    search_fields = ("name",)
    inlines = [CollectionMemberInline]


@admin.register(Folder)
class FolderAdmin(admin.ModelAdmin):
    list_display = ("name", "collection", "parent", "position")
    list_filter = ("collection",)


@admin.register(ApiRequest)
class ApiRequestAdmin(admin.ModelAdmin):
    list_display = ("name", "method", "url", "collection", "updated_at")
    list_filter = ("method", "collection")
    search_fields = ("name", "url")


@admin.register(Environment)
class EnvironmentAdmin(admin.ModelAdmin):
    list_display = ("name", "workspace")
    list_filter = ("workspace",)


@admin.register(Variable)
class VariableAdmin(admin.ModelAdmin):
    list_display = ("key", "environment", "collection", "is_secret")
    list_filter = ("is_secret",)
    search_fields = ("key",)


@admin.register(SavedResponse)
class SavedResponseAdmin(admin.ModelAdmin):
    list_display = ("name", "request", "status", "created_by", "created_at")
    search_fields = ("name",)
