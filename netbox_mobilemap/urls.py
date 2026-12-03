from django.urls import path

from . import views

urlpatterns = [
    path("", views.MapPageView.as_view(), name="map"),
    path("proxy/config/", views.ProxyConfigView.as_view(), name="proxy_config"),
    path("proxy/bounds/", views.ProxyBoundsView.as_view(), name="proxy_bounds"),
    path("proxy/features/", views.ProxyFeaturesView.as_view(), name="proxy_features"),
    path(
        "proxy/optical/active/",
        views.ProxyActiveEquipmentView.as_view(),
        name="proxy_optical_active",
    ),
    path(
        "proxy/features/<str:feature_id>/",
        views.ProxyFeatureDetailView.as_view(),
        name="proxy_feature",
    ),
    path(
        "proxy/features/<str:feature_id>/optical/",
        views.ProxyOpticalView.as_view(),
        name="proxy_optical",
    ),
    path(
        "proxy/optical/fibers/<str:fiber_id>/trace/",
        views.ProxyTraceView.as_view(),
        name="proxy_trace",
    ),
    path(
        "proxy/assets/<str:asset_id>/",
        views.ProxyAssetView.as_view(),
        name="proxy_asset",
    ),
]
