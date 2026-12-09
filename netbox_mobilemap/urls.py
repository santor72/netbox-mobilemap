from django.urls import path

from . import views

urlpatterns = [
    path("", views.MapPageView.as_view(), name="map"),
    path("proxy/config/", views.ProxyConfigView.as_view(), name="proxy_config"),
    path("proxy/maps/", views.ProxyMapsView.as_view(), name="proxy_maps"),
    path("proxy/layers/", views.ProxyLayersView.as_view(), name="proxy_layers"),
    path("proxy/bounds/", views.ProxyBoundsView.as_view(), name="proxy_bounds"),
    path("proxy/tiles/", views.ProxyTilesView.as_view(), name="proxy_tiles"),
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
