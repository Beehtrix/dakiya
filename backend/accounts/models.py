from django.conf import settings
from django.contrib.auth.models import AbstractUser
from django.db import models


class User(AbstractUser):
    """Fiberline user.

    A custom user model from the start, so fields can be added later without a painful
    migration. Sign-in is handled by Authelia (LDAP). Global roles come from LDAP groups.
    """

    # Last API call, updated at most every few minutes (see authentication.py).
    last_seen_at = models.DateTimeField(null=True, blank=True)
    # Set when an admin creates the account or resets its password: the generated password must be
    # replaced before anything else (see authentication.py). Cleared when the user changes it.
    must_change_password = models.BooleanField(default=False)
    # Member of fiberline-beta-testers (an outside tester, for example app-store reviewers). Set from
    # the directory on every request. Beta testers never see company workspaces or people.
    is_beta = models.BooleanField(default=False)


class AuditEntry(models.Model):
    """One change made on the users and roles admin page. Never holds a password."""

    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="audit_entries"
    )
    # Kept as text too, so the entry stays readable after the actor is deleted.
    actor_username = models.CharField(max_length=150)
    action = models.CharField(max_length=40)
    target = models.CharField(max_length=150)
    details = models.JSONField(default=dict, blank=True)

    class Meta:
        ordering = ["-created_at", "-id"]

    def __str__(self) -> str:
        return f"{self.actor_username} {self.action} {self.target}"
