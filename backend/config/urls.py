from django.contrib import admin
from django.urls import include, path

from accounts.views import me
from config import views

urlpatterns = [
    path("admin/", admin.site.urls),
    path("healthz/", views.healthz, name="healthz"),
    path("api/me/", me, name="me"),
    path("api/", include("accounts.urls")),
    path("api/", include("workspaces.urls")),
    path("api/", include("feedback.urls")),
    path("api/", include("analytics.urls")),
]
