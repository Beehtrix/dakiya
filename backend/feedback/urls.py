from django.urls import path

from . import views

urlpatterns = [
    path("feedback/", views.FeedbackListView.as_view(), name="feedback"),
    path("feedback/images/<int:pk>/", views.FeedbackImageView.as_view(), name="feedback-image"),
    path("feedback/<int:pk>/", views.FeedbackDetailView.as_view(), name="feedback-detail"),
    path("feedback/<int:pk>/messages/", views.FeedbackMessagesView.as_view(), name="feedback-messages"),
]
