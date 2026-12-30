import logging

from django.contrib.auth import get_user_model
from ldap3.core.exceptions import LDAPException
from rest_framework.decorators import api_view
from rest_framework.response import Response

from .directory import DirectoryError, get_directory

from .authentication import ADMIN_GROUP, BETA_GROUP


@api_view(["GET"])
def me(request):
    """The signed-in user, as seen by the backend. The desktop app uses it to show who is logged in."""
    user = request.user
    groups = getattr(user, "directory_groups", [])
    return Response(
        {
            "username": user.username,
            "email": user.email,
            "display_name": request.headers.get("Remote-Name", "").strip() or user.username,
            "groups": groups,
            "is_admin": ADMIN_GROUP in groups and BETA_GROUP not in groups,
            "is_beta": user.is_beta,
            "must_change_password": user.must_change_password,
        }
    )


log = logging.getLogger(__name__)


@api_view(["GET"])
def people(request):
    """Everyone in the organisation who can sign in, for the Share dialog. Names only.
    Beta testers get only other beta testers, never the company's people."""
    if request.user.is_beta:
        testers = get_user_model().objects.filter(is_active=True, is_beta=True).order_by("username")
        return Response(
            [{"username": u.username, "display_name": u.get_full_name() or u.first_name or u.username} for u in testers]
        )
    try:
        users = [
            {"username": u.username, "display_name": u.display_name}
            for u in get_directory().list_users()
            if u.active
        ]
    except (DirectoryError, LDAPException):
        # Directory down: people who have signed in before can still be shared with.
        log.warning("Directory unavailable; listing local users for sharing", exc_info=True)
        users = [
            {"username": u.username, "display_name": u.get_full_name() or u.username}
            for u in get_user_model().objects.filter(is_active=True).order_by("username")
        ]
    return Response(sorted(users, key=lambda u: u["display_name"].lower()))
