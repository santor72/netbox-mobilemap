"""Map page and whitelist proxy for mobilemap."""

from __future__ import annotations

import json
from typing import Any

from django.contrib.auth.mixins import LoginRequiredMixin
from django.http import HttpRequest, HttpResponse, JsonResponse
from django.shortcuts import render
from django.views import View

from netbox_mobilemap.client import MobileMapClient, MobileMapError, line_tile_templates
from netbox_mobilemap.settings import get_plugin_settings


def _client_from_settings() -> MobileMapClient:
    cfg = get_plugin_settings()
    return MobileMapClient(
        api_url=str(cfg.get("api_url") or ""),
        username=str(cfg.get("username") or ""),
        password=str(cfg.get("password") or ""),
        map_id=str(cfg.get("map_id") or ""),
        verify_ssl=bool(cfg.get("verify_ssl", True)),
    )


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
    """Single map page. Available to any authenticated NetBox user."""

    def get(self, request: HttpRequest) -> HttpResponse:
        cfg = get_plugin_settings()
        api_url = str(cfg.get("api_url") or "").strip()
        tiles_url = str(cfg.get("tiles_url") or "").strip()
        map_id = str(cfg.get("map_id") or "").strip()
        yandex_key = str(cfg.get("yandex_maps_api_key") or "").strip()

        page: dict[str, Any] = {
            "map_id": map_id,
            "yandex_maps_api_key": yandex_key,
            "tile_templates": None,
            "tile_z_min": None,
            "tile_z_max": None,
            "bounds": None,
            "bootstrap_error": None,
        }

        if not api_url or not map_id:
            page["bootstrap_error"] = "Задайте api_url и map_id в PLUGINS_CONFIG['netbox_mobilemap']."
        else:
            client = _client_from_settings()
            try:
                meta = client.get_tiles_meta()
                version = meta.get("lines_tile_version")
                page["tile_z_min"] = meta.get("z_min")
                page["tile_z_max"] = meta.get("z_max")
                if version and tiles_url:
                    page["tile_templates"] = line_tile_templates(
                        tiles_url, map_id, str(version)
                    )
                page["bounds"] = client.get_bounds()
            except MobileMapError as exc:
                detail = exc.body
                if isinstance(detail, dict):
                    page["bootstrap_error"] = json.dumps(detail, ensure_ascii=False)
                else:
                    page["bootstrap_error"] = f"mobilemap HTTP {exc.status_code}"
            except Exception as exc:  # noqa: BLE001 — surface config/network to the page
                page["bootstrap_error"] = str(exc)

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


class ProxyBoundsView(LoginRequiredMixin, View):
    def get(self, request: HttpRequest) -> HttpResponse:
        cfg = get_plugin_settings()
        if not str(cfg.get("map_id") or "").strip():
            return _misconfigured("map_id is empty")
        try:
            return JsonResponse(_client_from_settings().get_bounds())
        except MobileMapError as exc:
            return _error_response(exc)


class ProxyFeaturesView(LoginRequiredMixin, View):
    def get(self, request: HttpRequest) -> HttpResponse:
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
        # Browser map_id is ignored; settings map_id is used by the client.
        try:
            return JsonResponse(
                _client_from_settings().get_features(bbox, zoom)
            )
        except MobileMapError as exc:
            return _error_response(exc)


class ProxyActiveEquipmentView(LoginRequiredMixin, View):
    def get(self, request: HttpRequest) -> HttpResponse:
        try:
            return JsonResponse(_client_from_settings().get_active_equipment())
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
