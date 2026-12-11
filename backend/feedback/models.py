from django.conf import settings
from django.db import models


class Kind(models.TextChoices):
    FEATURE = "feature", "Feature request"
    SUGGESTION = "suggestion", "Suggestion"
    ENHANCEMENT = "enhancement", "Enhancement"
    BUG = "bug", "Bug"


class Status(models.TextChoices):
    OPEN = "open", "Open"
    CLOSED = "closed", "Closed"


class Feedback(models.Model):
    """One ticket. The first message holds the description; later messages are the conversation."""

    author = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="feedback")
    kind = models.CharField(max_length=20, choices=Kind.choices)
    title = models.CharField(max_length=120)
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.OPEN)
    created_at = models.DateTimeField(auto_now_add=True)
    # Moves on every new message, so the list can sort by latest activity.
    updated_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ["-updated_at", "-id"]


class FeedbackMessage(models.Model):
    feedback = models.ForeignKey(Feedback, on_delete=models.CASCADE, related_name="messages")
    author = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="+")
    # Whether the author was an admin when writing, so the thread keeps reading correctly later.
    by_admin = models.BooleanField(default=False)
    body = models.TextField(max_length=5000, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at", "id"]


class FeedbackImage(models.Model):
    """A screenshot kept in the database (so backups and access rules stay in one place)."""

    message = models.ForeignKey(FeedbackMessage, on_delete=models.CASCADE, related_name="images")
    name = models.CharField(max_length=120)
    content_type = models.CharField(max_length=40)
    size = models.PositiveIntegerField()
    data = models.BinaryField()

    class Meta:
        ordering = ["id"]
