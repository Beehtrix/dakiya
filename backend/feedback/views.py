"""Feedback tickets. Everyone can send feedback and see their own; admins see and answer all."""

import base64

from django.db import transaction
from django.db.models import Count, Prefetch
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers, status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.authentication import ADMIN_GROUP, BETA_GROUP

from .images import MAX_IMAGES, ImageInput
from .models import Feedback, FeedbackImage, FeedbackMessage, Kind, Status

BODY_MAX = 5000


def is_admin(user) -> bool:
    groups = getattr(user, "directory_groups", [])
    return ADMIN_GROUP in groups and BETA_GROUP not in groups


def display_name(user) -> str:
    return user.first_name or user.username


def visible(user):
    qs = Feedback.objects.select_related("author")
    return qs if is_admin(user) else qs.filter(author=user)


def person(user):
    return {"username": user.username, "display_name": display_name(user)}


def image_meta(image):
    return {"id": image.id, "name": image.name, "content_type": image.content_type, "size": image.size}


def message_json(message):
    return {
        "id": message.id,
        "author": person(message.author),
        "by_admin": message.by_admin,
        "body": message.body,
        "created_at": message.created_at,
        "images": [image_meta(i) for i in message.images.all()],
    }


def summary_json(feedback, last_by_admin=None):
    return {
        "id": feedback.id,
        "kind": feedback.kind,
        "title": feedback.title,
        "status": feedback.status,
        "author": person(feedback.author),
        "created_at": feedback.created_at,
        "updated_at": feedback.updated_at,
        "message_count": getattr(feedback, "message_count", None),
        "last_by_admin": last_by_admin,
    }


class MessageInput(serializers.Serializer):
    body = serializers.CharField(max_length=BODY_MAX, allow_blank=True, trim_whitespace=True, default="")
    images = ImageInput(many=True, required=False, default=list)

    def validate_images(self, value):
        if len(value) > MAX_IMAGES:
            raise serializers.ValidationError(f"At most {MAX_IMAGES} images per message.")
        return value

    def validate(self, attrs):
        if not attrs["body"] and not attrs["images"]:
            raise serializers.ValidationError("Write something or attach an image.")
        return attrs


class NewFeedbackInput(MessageInput):
    kind = serializers.ChoiceField(choices=Kind.choices)
    title = serializers.CharField(max_length=120, trim_whitespace=True)

    def validate(self, attrs):
        if not attrs["body"]:
            raise serializers.ValidationError({"body": "Describe it in a few words."})
        return attrs


class UpdateInput(serializers.Serializer):
    kind = serializers.ChoiceField(choices=Kind.choices, required=False)
    status = serializers.ChoiceField(choices=Status.choices, required=False)


def add_message(feedback, user, data):
    message = FeedbackMessage.objects.create(
        feedback=feedback, author=user, by_admin=is_admin(user), body=data["body"]
    )
    FeedbackImage.objects.bulk_create(
        FeedbackImage(
            message=message,
            name=i["name"],
            content_type=i["content_type"],
            size=len(i["bytes"]),
            data=i["bytes"],
        )
        for i in data["images"]
    )
    changes = {"updated_at": timezone.now()}
    # Only admins can close a ticket, so the author replying is how it gets reopened.
    if not message.by_admin and feedback.status == Status.CLOSED:
        changes["status"] = Status.OPEN
        feedback.status = Status.OPEN
    Feedback.objects.filter(pk=feedback.pk).update(**changes)
    return message


def detail_json(feedback):
    messages = feedback.messages.select_related("author").prefetch_related(
        # Only the metadata: the image bytes are fetched one at a time.
        Prefetch("images", queryset=FeedbackImage.objects.defer("data"))
    )
    result = summary_json(feedback)
    result["messages"] = [message_json(m) for m in messages]
    return result


class FeedbackListView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        rows = list(visible(request.user).annotate(message_count=Count("messages")))
        last = {}
        # Who wrote last, so the list can say "Awaiting reply" or "Replied".
        for fid, by_admin in (
            FeedbackMessage.objects.filter(feedback__in=rows).order_by("created_at", "id").values_list("feedback_id", "by_admin")
        ):
            last[fid] = by_admin
        return Response({"is_admin": is_admin(request.user), "results": [summary_json(f, last.get(f.id)) for f in rows]})

    @transaction.atomic
    def post(self, request):
        data = NewFeedbackInput(data=request.data)
        data.is_valid(raise_exception=True)
        v = data.validated_data
        feedback = Feedback.objects.create(author=request.user, kind=v["kind"], title=v["title"])
        add_message(feedback, request.user, v)
        return Response(detail_json(feedback), status=status.HTTP_201_CREATED)


class FeedbackDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, pk):
        return Response(detail_json(get_object_or_404(visible(request.user), pk=pk)))

    def patch(self, request, pk):
        feedback = get_object_or_404(visible(request.user), pk=pk)
        if not is_admin(request.user):
            return Response({"detail": "Only admins can change a ticket."}, status=status.HTTP_403_FORBIDDEN)
        data = UpdateInput(data=request.data)
        data.is_valid(raise_exception=True)
        for field, value in data.validated_data.items():
            setattr(feedback, field, value)
        feedback.save(update_fields=list(data.validated_data) or None)
        return Response(detail_json(feedback))


class FeedbackMessagesView(APIView):
    permission_classes = [IsAuthenticated]

    @transaction.atomic
    def post(self, request, pk):
        feedback = get_object_or_404(visible(request.user), pk=pk)
        data = MessageInput(data=request.data)
        data.is_valid(raise_exception=True)
        add_message(feedback, request.user, data.validated_data)
        return Response(detail_json(feedback), status=status.HTTP_201_CREATED)


class FeedbackImageView(APIView):
    """The image as base64 in JSON, so the desktop app's API bridge can carry it."""

    permission_classes = [IsAuthenticated]

    def get(self, request, pk):
        image = get_object_or_404(
            FeedbackImage.objects.select_related("message__feedback"),
            pk=pk,
            message__feedback__in=visible(request.user),
        )
        return Response(
            {
                "name": image.name,
                "content_type": image.content_type,
                "data": base64.b64encode(bytes(image.data)).decode("ascii"),
            }
        )
