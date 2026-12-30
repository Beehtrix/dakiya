"""Usage analytics.

Raw events are small and short-lived (UsageEvent, pruned after RAW_KEEP_DAYS). An hourly job
(`manage.py rollup_usage`) summarises them into HourlyUsage. The dashboard reads only the
summary tables, never the raw events. Events hold counts and ids only: no URLs, headers or bodies.
"""

from django.conf import settings
from django.db import models
from django.utils import timezone

from workspaces.models import Collection, Workspace


class UsageEvent(models.Model):
    class Kind(models.TextChoices):
        SEND = "send", "Request sent"
        ACTIVE = "active", "Workspace open"

    created_at = models.DateTimeField(default=timezone.now, db_index=True)
    kind = models.CharField(max_length=8, choices=Kind.choices)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    workspace = models.ForeignKey(Workspace, on_delete=models.SET_NULL, null=True, related_name="+")
    collection = models.ForeignKey(Collection, on_delete=models.SET_NULL, null=True, related_name="+")
    method = models.CharField(max_length=7, blank=True)
    # First digit of the HTTP status (2, 3, 4, 5); 0 when no response came back (failed or cancelled).
    status_class = models.PositiveSmallIntegerField(default=0)


class HourlyUsage(models.Model):
    """One row per hour, user, workspace, collection and method. `hour` is the start of the hour (UTC).
    A user who only had a workspace open has a row with requests = 0 and no collection or method.

    Uniqueness is enforced by the rollup job locking RollupState (pk=1) with select_for_update()
    rather than a DB UNIQUE index, because MariaDB treats NULL foreign keys as distinct values."""

    hour = models.DateTimeField(db_index=True)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    workspace = models.ForeignKey(Workspace, on_delete=models.SET_NULL, null=True, related_name="+")
    collection = models.ForeignKey(Collection, on_delete=models.SET_NULL, null=True, related_name="+")
    method = models.CharField(max_length=7, blank=True)
    requests = models.PositiveIntegerField(default=0)
    errors = models.PositiveIntegerField(default=0)


class RollupState(models.Model):
    """The single row (pk=1) describing the last run of the job, plus the totals it counted."""

    # Last run's hour (UTC); the next run recomputes from 1 hour before this to catch late-committed events.
    done_until = models.DateTimeField(null=True, blank=True)
    updated_at = models.DateTimeField(null=True, blank=True)
    total_users = models.PositiveIntegerField(default=0)
    total_workspaces = models.PositiveIntegerField(default=0)
    total_collections = models.PositiveIntegerField(default=0)
    total_requests = models.PositiveIntegerField(default=0)
