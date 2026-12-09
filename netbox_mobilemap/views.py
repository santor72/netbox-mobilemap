"""Map page and whitelist proxy for mobilemap."""

from __future__ import annotations

from typing import Any

from django.contrib.auth.mixins import LoginRequiredMixin
from django.http import HttpRequest, HttpResponse, JsonResponse
from django.shortcuts import render
from django.views import View

from netbox_mobilemap.client import (
    MobileMapClient,
    MobileMapError,
    line_tile_templates,
    parse_uuid,
)
from netbox_mobilemap.settings import get_plugin_settings


def _client_from_settings() -> MobileMapClient:
    cfg = get_plugin_settings()
    return MobileMapClient(
        api_url=str(cfg.get("api_url") or ""),
        username=str(cfg.get("username") or ""),
        password=str(cfg.get("password") or ""),
        verify_ssl=bool(cfg.get("verify_ssl", True)),
    )


def _settings_map_id() -> str:
    return str(get_plugin_settings().get("map_id") or "").strip()


def _map_id_or_error(request: HttpRequest) -> tuple[str | None, HttpResponse | None]:
    """Prefer query map_id; if absent, use PLUGINS_CONFIG map_id."""
    raw = (request.GET.get("map_id") or "").strip()
    if not raw:
        raw = _settings_map_id()
    if not raw:
        return None, JsonResponse(
            {
                "detail": {
                    "code": "BAD_MAP_ID",
                    "error": "map_id is required (query or PLUGINS_CONFIG)",
                }
            },
            status=400,
        )
    try:
        return (
            parse_uuid(raw, code="BAD_MAP_ID", error="map_id must be a UUID"),
            None,
        )
    except MobileMapError as exc:
        return None, _error_response(exc)


def _error_response(exc: MobileMapError) -> HttpResponse:
    """Proxy mobilemap status and body; never turn it into a Django HTML traceback."""
    body = exc.body
    if isinstance(body, (dict, list)):
        return JsonResponse(body, status=exc.status_code, safe=False)
    if isinstance(body, bytes):
        content_type = exc.content_type or "application/octet-stream"
        return HttpResponse(body, status=exc.status_code, content_type=content_type)
    if isinstance(body, str):
        return HttpResponse(
            body,
            status=exc.status_code,
            content_type=exc.content_type or "text/plain; charset=utf-8",
        )
    return JsonResponse(
        {"detail": {"code": "UPSTREAM_ERROR", "error": str(exc)}},
        status=exc.status_code or 502,
    )


def _misconfigured(message: str) -> JsonResponse:
    return JsonResponse(
        {"detail": {"code": "PLUGIN_MISCONFIGURED", "error": message}},
        status=503,
    )


class MapPageView(LoginRequiredMixin, View):
    """Map page. Available to any authenticated NetBox user.

    ``map_id`` in settings is only the preferred map when the browser has no
    saved choice. The list itself comes from mobilemap.
    """

    def get(self, request: HttpRequest) -> HttpResponse:
        cfg = get_plugin_settings()
        api_url = str(cfg.get("api_url") or "").strip()
        map_id = str(cfg.get("map_id") or "").strip()
        yandex_key = str(cfg.get("yandex_maps_api_key") or "").strip()

        page: dict[str, Any] = {
            "map_id": map_id,
            "yandex_maps_api_key": yandex_key,
            "bootstrap_error": None,
        }

        if not api_url:
            page["bootstrap_error"] = (
                "Задайте api_url в PLUGINS_CONFIG['netbox_mobilemap']."
            )

        return render(
            request,
            "netbox_mobilemap/map.html",
            {"page_config": page},
        )


class ProxyConfigView(LoginRequiredMixin, View):
    def get(self, request: HttpRequest) -> HttpResponse:
        cfg = get_plugin_settings()
        if not str(cfg.get("api_url") or "").strip():
            return _misconfigured("api_url is empty")
        try:
            return JsonResponse(_client_from_settings().get_config())
        except MobileMapError as exc:
            return _error_response(exc)


class ProxyMapsView(LoginRequiredMixin, View):
    def get(self, request: HttpRequest) -> HttpResponse:
        cfg = get_plugin_settings()
        if not str(cfg.get("api_url") or "").strip():
            return _misconfigured("api_url is empty")
        try:
            return JsonResponse(_client_from_settings().list_maps())
        except MobileMapError as exc:
            return _error_response(exc)


class ProxyLayersView(LoginRequiredMixin, View):
    def get(self, request: HttpRequest) -> HttpResponse:
        map_id, error = _map_id_or_error(request)
        if error is not None:
            return error
        try:
            return JsonResponse(_client_from_settings().list_layers(map_id or ""))
        except MobileMapError as exc:
            return _error_response(exc)


class ProxyBoundsView(LoginRequiredMixin, View):
    def get(self, request: HttpRequest) -> HttpResponse:
        map_id, error = _map_id_or_error(request)
        if error is not None:
            return error
        try:
            return JsonResponse(_client_from_settings().get_bounds(map_id or ""))
        except MobileMapError as exc:
            return _error_response(exc)


class ProxyTilesView(LoginRequiredMixin, View):
    """Tile URL templates for one map. Raw tiles/meta is not forwarded."""

    def get(self, request: HttpRequest) -> HttpResponse:
        map_id, error = _map_id_or_error(request)
        if error is not None:
            return error
        cfg = get_plugin_settings()
        tiles_url = str(cfg.get("tiles_url") or "").strip()
        try:
            meta = _client_from_settings().get_tiles_meta(map_id or "")
        except MobileMapError as exc:
            return _error_response(exc)
        version = meta.get("lines_tile_version") if isinstance(meta, dict) else None
        templates = None
        if version and tiles_url:
            templates = line_tile_templates(tiles_url, map_id or "", str(version))
        return JsonResponse(
            {
                "tile_templates": templates,
                "tile_z_min": meta.get("z_min") if isinstance(meta, dict) else None,
                "tile_z_max": meta.get("z_max") if isinstance(meta, dict) else None,
            }
        )


class ProxyFeaturesView(LoginRequiredMixin, View):
    def get(self, request: HttpRequest) -> HttpResponse:
        map_id, error = _map_id_or_error(request)
        if error is not None:
            return error
        bbox = request.GET.get("bbox")
        zoom = request.GET.get("zoom")
        if not bbox or zoom is None:
            return JsonResponse(
                {
                    "detail": {
                        "code": "BAD_QUERY",
                        "error": "bbox and zoom are required",
                    }
                },
                status=400,
            )
        try:
            return JsonResponse(
                _client_from_settings().get_features(
                    map_id or "",
                    bbox,
                    zoom,
                    layers=request.GET.get("layers"),
                )
            )
        except MobileMapError as exc:
            return _error_response(exc)


class ProxyActiveEquipmentView(LoginRequiredMixin, View):
    def get(self, request: HttpRequest) -> HttpResponse:
        map_id, error = _map_id_or_error(request)
        if error is not None:
            return error
        try:
            return JsonResponse(
                _client_from_settings().get_active_equipment(map_id or "")
            )
        except MobileMapError as exc:
            return _error_response(exc)


class ProxyFeatureDetailView(LoginRequiredMixin, View):
    def get(self, request: HttpRequest, feature_id: str) -> HttpResponse:
        try:
            return JsonResponse(_client_from_settings().get_feature(feature_id))
        except MobileMapError as exc:
            return _error_response(exc)


class ProxyOpticalView(LoginRequiredMixin, View):
    def get(self, request: HttpRequest, feature_id: str) -> HttpResponse:
        try:
            return JsonResponse(_client_from_settings().get_optical(feature_id))
        except MobileMapError as exc:
            return _error_response(exc)


class ProxyTraceView(LoginRequiredMixin, View):
    def get(self, request: HttpRequest, fiber_id: str) -> HttpResponse:
        side = request.GET.get("side")
        if side not in ("1", "2"):
            return JsonResponse(
                {
                    "detail": {
                        "code": "BAD_QUERY",
                        "error": "side must be 1 or 2",
                    }
                },
                status=400,
            )
        lambda_nm = request.GET.get("lambda")
        try:
            return JsonResponse(
                _client_from_settings().trace_fiber(
                    fiber_id, side=side, lambda_nm=lambda_nm
                )
            )
        except MobileMapError as exc:
            return _error_response(exc)


class ProxyAssetView(LoginRequiredMixin, View):
    def get(self, request: HttpRequest, asset_id: str) -> HttpResponse:
        try:
            content, content_type = _client_from_settings().get_asset(asset_id)
        except MobileMapError as exc:
            return _error_response(exc)
        return HttpResponse(
            content,
            content_type=content_type or "image/png",
        )
