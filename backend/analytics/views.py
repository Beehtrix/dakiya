"""POST /api/usage/send/   the app reports one sent request (ids and status only)
GET  /api/analytics/      the dashboard numbers, admins only; reads the hourly summary tables
"""

from collections import defaultdict
from datetime import datetime, timedelta, timezone as dt_timezone
from zoneinfo import ZoneInfo

from django.conf import settings
from django.db.models import Max, Sum
from django.utils import timezone
from rest_framework import serializers
from rest_framework.permissions import BasePermission, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.authentication import ADMIN_GROUP, BETA_GROUP
from workspaces import permissions
from workspaces.models import Collection, HttpMethod

from . import usage
from .models import HourlyUsage, RollupState

MAX_DAYS = 90
TOP = 10


class IsAnalyticsAdmin(BasePermission):
    message = "Only Dakiya admins can see analytics."

    def has_permission(self, request, view):
        groups = getattr(request.user, "directory_groups", [])
        return ADMIN_GROUP in groups and BETA_GROUP not in groups


class SendSerializer(serializers.Serializer):
    workspace = serializers.IntegerField(required=False, allow_null=True)
    collection = serializers.IntegerField(required=False, allow_null=True)
    method = serializers.ChoiceField(choices=HttpMethod.choices)
    # 0 = no response (failed or cancelled)
    status = serializers.IntegerField(min_value=0, max_value=599)


class RecordSendView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        data = SendSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        d = data.validated_data
        workspace_id = d.get("workspace")
        collection_id = d.get("collection")
        # Only requests the user could really have sent are counted.
        if collection_id is not None:
            collection = Collection.objects.filter(pk=collection_id).first()
            if collection is None or not permissions.can_view_collection(request.user, collection):
                return Response(status=404)
            workspace_id = collection.workspace_id
        elif workspace_id is not None:
            if not permissions.can_view_workspace(request.user, workspace_id):
                return Response(status=404)
        else:
            return Response({"detail": "Give a workspace or a collection."}, status=400)
        usage.record_send(request.user, workspace_id, collection_id, d["method"], d["status"])
        return Response(status=204)


def local_zone():
    return ZoneInfo(settings.TIME_ZONE)


class AnalyticsView(APIView):
    permission_classes = [IsAuthenticated, IsAnalyticsAdmin]

    def get(self, request):
        try:
            days = max(1, min(MAX_DAYS, int(request.query_params.get("days", 30))))
        except ValueError:
            days = 30
        zone = local_zone()
        now = timezone.now()
        today = now.astimezone(zone).date()
        first_day = today - timedelta(days=days - 1)
        since = datetime.combine(first_day, datetime.min.time(), tzinfo=zone).astimezone(dt_timezone.utc)

        state = RollupState.objects.filter(pk=1).first()
        if state is None or state.updated_at is None:
            return Response({"ready": False, "range_days": days})

        rows = HourlyUsage.objects.filter(hour__gte=since)
        # Counts per user and hour: small even for months of data (one row per user, workspace, hour...).
        per_user_hour = rows.values("hour", "user_id").annotate(r=Sum("requests"), e=Sum("errors"))

        def day_of(hour):
            # An hour belongs to the local day it starts in (up to 30 minutes of drift in IST).
            return hour.astimezone(zone).date()

        daily = {first_day + timedelta(days=i): {"requests": 0, "errors": 0, "users": set()} for i in range(days)}
        users_in = {1: set(), 7: set(), 30: set()}
        for row in per_user_hour:
            day = day_of(row["hour"])
            if day not in daily:
                continue
            bucket = daily[day]
            bucket["requests"] += row["r"] or 0
            bucket["errors"] += row["e"] or 0
            if row["user_id"] is not None:
                bucket["users"].add(row["user_id"])
                age = (today - day).days
                for window in users_in:
                    if age < window:
                        users_in[window].add(row["user_id"])

        # When the chart range is shorter than 30 days, active_users.month still reflects the full 30-day window.
        if days < 30:
            month_first_day = today - timedelta(days=29)
            month_since = datetime.combine(month_first_day, datetime.min.time(), tzinfo=zone).astimezone(dt_timezone.utc)
            active_rows = (
                HourlyUsage.objects.filter(hour__gte=month_since, user_id__isnull=False)
                .values("hour", "user_id")
                .distinct()
            )
            for row in active_rows:
                age = (today - day_of(row["hour"])).days
                if 0 <= age < 30:
                    for window in users_in:
                        if age < window:
                            users_in[window].add(row["user_id"])

        total_requests = sum(b["requests"] for b in daily.values())
        total_errors = sum(b["errors"] for b in daily.values())

        def top(group_fields, name_field, extra=()):
            data = defaultdict(lambda: {"requests": 0, "users": set()})
            meta = {}
            for row in rows.exclude(**{f"{group_fields}__isnull": True}).values(group_fields, name_field, "user_id", *extra).annotate(r=Sum("requests"), last=Max("hour")):
                key = row[group_fields]
                data[key]["requests"] += row["r"] or 0
                if row["user_id"] is not None:
                    data[key]["users"].add(row["user_id"])
                m = meta.setdefault(key, {"name": row[name_field], "last": row["last"], **{x: row[x] for x in extra}})
                m["last"] = max(m["last"], row["last"])
            out = [
                {"id": key, "name": meta[key]["name"], "requests": v["requests"], "active_users": len(v["users"]),
                 "last_active": meta[key]["last"], **{x: meta[key][x] for x in extra}}
                for key, v in data.items()
            ]
            out.sort(key=lambda x: (-x["requests"], -x["active_users"], x["name"].lower()))
            return out[:TOP]

        by_user = defaultdict(lambda: {"requests": 0, "days": set(), "last": None})
        for row in rows.values("user_id", "user__username", "user__first_name", "hour").annotate(r=Sum("requests")):
            if row["user_id"] is None:
                continue
            u = by_user[(row["user_id"], row["user__username"], row["user__first_name"])]
            u["requests"] += row["r"] or 0
            u["days"].add(day_of(row["hour"]))
            u["last"] = row["hour"] if u["last"] is None else max(u["last"], row["hour"])
        users = sorted(
            (
                {"username": k[1], "name": k[2] or k[1], "requests": v["requests"], "active_days": len(v["days"]), "last_active": v["last"]}
                for k, v in by_user.items()
            ),
            key=lambda x: (-x["requests"], -x["active_days"], x["username"]),
        )[:15]

        methods = {
            r["method"]: r["n"]
            for r in rows.exclude(method="").values("method").annotate(n=Sum("requests"))
            if r["n"]
        }

        return Response(
            {
                "ready": True,
                "updated_at": state.updated_at,
                "range_days": days,
                "totals": {
                    "users": state.total_users,
                    "workspaces": state.total_workspaces,
                    "collections": state.total_collections,
                    "saved_requests": state.total_requests,
                },
                "active_users": {"today": len(users_in[1]), "week": len(users_in[7]), "month": len(users_in[30])},
                "requests": total_requests,
                "errors": total_errors,
                "daily": [
                    {"date": d.isoformat(), "requests": b["requests"], "errors": b["errors"], "active_users": len(b["users"])}
                    for d, b in daily.items()
                ],
                "workspaces": top("workspace_id", "workspace__name"),
                "collections": top("collection_id", "collection__name", extra=("collection__workspace__name",)),
                "users": users,
                "methods": methods,
            }
        )
