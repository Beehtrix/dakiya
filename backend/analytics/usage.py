"""Writing usage events. Never raises into the caller: analytics must not break the app."""

import logging
from datetime import timezone as dt_timezone

from .models import UsageEvent

log = logging.getLogger(__name__)


def hour_of(moment):
    return moment.astimezone(dt_timezone.utc).replace(minute=0, second=0, microsecond=0)


def record_send(user, workspace_id, collection_id, method, status):
    try:
        UsageEvent.objects.create(
            kind=UsageEvent.Kind.SEND,
            user=user,
            workspace_id=workspace_id,
            collection_id=collection_id,
            method=method,
            status_class=status // 100 if 200 <= status <= 599 else 0,
        )
    except Exception:  # noqa: BLE001
        log.exception("Could not record a usage event")


def record_active(user, workspace_id):
    try:
        UsageEvent.objects.create(kind=UsageEvent.Kind.ACTIVE, user=user, workspace_id=workspace_id)
    except Exception:  # noqa: BLE001
        log.exception("Could not record a usage event")
