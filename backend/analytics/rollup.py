"""The hourly job: raw events -> HourlyUsage, plus the totals the dashboard shows.

Safe to run again at any time: it locks RollupState inside a transaction, then deletes and rebuilds
every hour starting from an overlap window before the last finished hour, so concurrent runs cannot
duplicate rows and late-committed boundary-hour events are not skipped permanently.
"""

from datetime import timedelta, timezone as dt_timezone

from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import Count, Min, Q
from django.db.models.functions import TruncHour
from django.utils import timezone

from workspaces.models import ApiRequest, Collection, Workspace

from .models import HourlyUsage, RollupState, UsageEvent

RAW_KEEP_DAYS = 90
OVERLAP = timedelta(hours=1)


def run(now=None):
    """Returns a short summary: hours rebuilt, rows written, raw events pruned."""
    now = now or timezone.now()
    current = now.astimezone(dt_timezone.utc).replace(minute=0, second=0, microsecond=0)
    User = get_user_model()
    failed = Q(status_class=0) | Q(status_class__gte=4)
    sends = Q(kind=UsageEvent.Kind.SEND)

    with transaction.atomic():
        state, _ = RollupState.objects.select_for_update().get_or_create(pk=1)

        start = state.done_until
        if start is None:
            first = UsageEvent.objects.aggregate(first=Min("created_at"))["first"]
            start = first.astimezone(dt_timezone.utc).replace(minute=0, second=0, microsecond=0) if first else current
        else:
            start = start.astimezone(dt_timezone.utc).replace(minute=0, second=0, microsecond=0) - OVERLAP
        start = min(start, current)

        grouped = (
            UsageEvent.objects.filter(created_at__gte=start)
            .annotate(hour=TruncHour("created_at", tzinfo=dt_timezone.utc))
            .values("hour", "user_id", "workspace_id", "collection_id", "method")
            .annotate(requests=Count("id", filter=sends), errors=Count("id", filter=sends & failed))
        )
        rows = [
            HourlyUsage(
                hour=g["hour"],
                user_id=g["user_id"],
                workspace_id=g["workspace_id"],
                collection_id=g["collection_id"],
                method=g["method"],
                requests=g["requests"],
                errors=g["errors"],
            )
            for g in grouped
        ]

        HourlyUsage.objects.filter(hour__gte=start).delete()
        HourlyUsage.objects.bulk_create(rows, batch_size=500)
        state.done_until = current if state.done_until is None else max(state.done_until, current)
        state.updated_at = now
        state.total_users = User.objects.filter(is_active=True).count()
        state.total_workspaces = Workspace.objects.count()
        state.total_collections = Collection.objects.count()
        state.total_requests = ApiRequest.objects.count()
        state.save()

    pruned, _ = UsageEvent.objects.filter(created_at__lt=now - timedelta(days=RAW_KEEP_DAYS)).delete()
    hours = int((current - start) / timedelta(hours=1)) + 1
    return {"hours": hours, "rows": len(rows), "pruned": pruned}
