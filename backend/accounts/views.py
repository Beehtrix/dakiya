from rest_framework.decorators import api_view
from rest_framework.response import Response

from .authentication import ADMIN_GROUP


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
            "is_admin": ADMIN_GROUP in groups,
        }
    )
