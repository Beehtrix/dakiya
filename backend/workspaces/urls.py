from rest_framework.routers import SimpleRouter

from . import views

router = SimpleRouter()
router.register("workspaces", views.WorkspaceViewSet, basename="workspace")
router.register("workspace-members", views.WorkspaceMemberViewSet, basename="workspace-member")
router.register("collections", views.CollectionViewSet, basename="collection")
router.register("collection-members", views.CollectionMemberViewSet, basename="collection-member")
router.register("folders", views.FolderViewSet, basename="folder")
router.register("requests", views.ApiRequestViewSet, basename="request")
router.register("saved-responses", views.SavedResponseViewSet, basename="saved-response")
router.register("environments", views.EnvironmentViewSet, basename="environment")
router.register("variables", views.VariableViewSet, basename="variable")

urlpatterns = router.urls
