from django.urls import path

from . import views

urlpatterns = [
    path("usage/send/", views.RecordSendView.as_view(), name="usage-send"),
    path("analytics/", views.AnalyticsView.as_view(), name="analytics"),
]
