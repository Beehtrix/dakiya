from datetime import timedelta

from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework import authentication, exceptions

ADMIN_GROUP = "fiberline-admins"
BETA_GROUP = "fiberline-beta-testers"
# "Last seen" is written at most this often, so reads do not turn into writes.
LAST_SEEN_STEP = timedelta(minutes=5)
# All a user with a temporary password may call until they choose their own.
PASSWORD_CHANGE_PATHS = ("/api/me/", "/api/me/password/")


class AutheliaHeaderAuthentication(authentication.BaseAuthentication):
    """Authenticates requests forwarded by Authelia through Caddy's forward_auth.

    Caddy copies Remote-User, Remote-Groups, Remote-Name and Remote-Email from Authelia and
    overwrites any values the client sent. This is safe only because the backend publishes no
    port: all traffic must enter through Caddy. Never expose this service directly.
    """

    def authenticate(self, request):
        username = request.headers.get("Remote-User", "").strip()
        if not username:
            return None

        groups = [g.strip() for g in request.headers.get("Remote-Groups", "").split(",") if g.strip()]
        email = request.headers.get("Remote-Email", "").strip()

        User = get_user_model()
        user, _ = User.objects.get_or_create(username=username, defaults={"email": email})
        if not user.is_active:
            raise exceptions.AuthenticationFailed("Account is disabled.")

        # Keep the local copy in step with the directory on every request.
        changed = []
        if email and user.email != email:
            user.email = email
            changed.append("email")
        name = request.headers.get("Remote-Name", "").strip()[:150]
        if name and user.first_name != name:
            # Display name from the directory, shown to others (for example in presence).
            user.first_name = name
            changed.append("first_name")
        # The beta group wins over every other group: a tester who is also put in a company group
        # by mistake still sees nothing of the company.
        is_beta = BETA_GROUP in groups
        is_admin = ADMIN_GROUP in groups and not is_beta
        if user.is_staff != is_admin:
            user.is_staff = is_admin
            changed.append("is_staff")
        if user.is_beta != is_beta:
            user.is_beta = is_beta
            changed.append("is_beta")
        now = timezone.now()
        if user.last_seen_at is None or now - user.last_seen_at > LAST_SEEN_STEP:
            user.last_seen_at = now
            changed.append("last_seen_at")
        if changed:
            user.save(update_fields=changed)

        if user.must_change_password and request.path not in PASSWORD_CHANGE_PATHS:
            raise exceptions.PermissionDenied(
                "Choose your own password before going on.", code="password_change_required"
            )

        user.directory_groups = [BETA_GROUP] if is_beta else groups
        return (user, None)

    def authenticate_header(self, request):
        # Makes DRF answer 401 (not 403) when the identity headers are invalid.
        return "Remote-User"
