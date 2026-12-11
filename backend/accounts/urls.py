from django.urls import path, re_path

from . import admin_api, views

# Same pattern the API accepts for new usernames; older directory names may also use capitals.
USERNAME = r"(?P<username>[A-Za-z0-9._-]{1,64})"

urlpatterns = [
    path("people/", views.people, name="people"),
    path("me/password/", admin_api.ChangeOwnPasswordView.as_view(), name="me-password"),
    path("admin/users/", admin_api.UserListView.as_view(), name="admin-users"),
    path("admin/users/import/", admin_api.ImportUsersView.as_view(), name="admin-users-import"),
    re_path(rf"^admin/users/{USERNAME}/$", admin_api.UserDetailView.as_view(), name="admin-user"),
    re_path(rf"^admin/users/{USERNAME}/reset-password/$", admin_api.ResetPasswordView.as_view(), name="admin-user-reset"),
    re_path(
        rf"^admin/users/{USERNAME}/access/(?P<kind>workspace|collection)/(?P<pk>\d+)/$",
        admin_api.RevokeAccessView.as_view(),
        name="admin-user-access",
    ),
    path("admin/audit/", admin_api.AuditListView.as_view(), name="admin-audit"),
]
