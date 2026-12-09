"""HTTP client for the mobilemap API whitelist."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any
from urllib.parse import urljoin

import requests

# Map and layer ids are UUIDs. Anything else must not be interpolated into a path.
_UUID_RE = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-"
    r"[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)


class MobileMapError(Exception):
    def __init__(
        self,
        status_code: int,
        body: bytes | str | dict | list | None = None,
        content_type: str | None = None,
    ):
        self.status_code = status_code
        self.body = body
        self.content_type = content_type
        super().__init__(f"mobilemap HTTP {status_code}")


def parse_uuid(value: str, *, code: str, error: str) -> str:
    cleaned = (value or "").strip()
    if not _UUID_RE.fullmatch(cleaned):
        raise MobileMapError(
            400,
            body={"detail": {"code": code, "error": error}},
        )
    return cleaned


@dataclass(frozen=True)
class MobileMapClient:
    api_url: str
    username: str
    password: str
    verify_ssl: bool = True
    timeout: float = 30.0

    def _base(self) -> str:
        return self.api_url.rstrip("/") + "/"

    def _auth(self) -> tuple[str, str]:
        return (self.username, self.password)

    def request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        accept: str | None = None,
    ) -> requests.Response:
        url = urljoin(self._base(), path.lstrip("/"))
        headers = {}
        if accept:
            headers["Accept"] = accept
        response = requests.request(
            method,
            url,
            params=params,
            auth=self._auth(),
            headers=headers,
            verify=self.verify_ssl,
            timeout=self.timeout,
        )
        return response

    def get_json(
        self, path: str, *, params: dict[str, Any] | None = None
    ) -> Any:
        response = self.request(
            "GET", path, params=params, accept="application/json"
        )
        if response.status_code >= 400:
            body: Any
            try:
                body = response.json()
            except ValueError:
                body = response.content
            raise MobileMapError(
                response.status_code,
                body=body,
                content_type=response.headers.get("Content-Type"),
            )
        if response.status_code == 204:
            return None
        return response.json()

    def get_bytes(
        self, path: str, *, accept: str | None = None
    ) -> tuple[bytes, str | None]:
        response = self.request("GET", path, accept=accept)
        if response.status_code >= 400:
            body: Any
            try:
                body = response.json()
            except ValueError:
                body = response.content
            raise MobileMapError(
                response.status_code,
                body=body,
                content_type=response.headers.get("Content-Type"),
            )
        return response.content, response.headers.get("Content-Type")

    def get_config(self) -> dict:
        data = self.get_json("api/config")
        if isinstance(data, dict):
            data = dict(data)
            data.pop("yandex_maps_api_key", None)
        return data

    def list_maps(self) -> dict:
        return self.get_json("api/maps")

    def list_layers(self, map_id: str) -> dict:
        map_id = parse_uuid(
            map_id, code="BAD_MAP_ID", error="map_id must be a UUID"
        )
        return self.get_json(f"api/maps/{map_id}/layers")

    def get_bounds(self, map_id: str) -> dict:
        map_id = parse_uuid(
            map_id, code="BAD_MAP_ID", error="map_id must be a UUID"
        )
        return self.get_json(f"api/maps/{map_id}/bounds")

    def get_tiles_meta(self, map_id: str) -> dict:
        map_id = parse_uuid(
            map_id, code="BAD_MAP_ID", error="map_id must be a UUID"
        )
        return self.get_json(f"api/maps/{map_id}/tiles/meta")

    def get_features(
        self,
        map_id: str,
        bbox: str,
        zoom: str | int,
        layers: str | None = None,
    ) -> dict:
        map_id = parse_uuid(
            map_id, code="BAD_MAP_ID", error="map_id must be a UUID"
        )
        params: dict[str, Any] = {"bbox": bbox, "zoom": str(zoom)}
        layer_ids = _parse_layer_ids(layers)
        if layer_ids:
            params["layers"] = ",".join(layer_ids)
        return self.get_json(f"api/maps/{map_id}/features", params=params)

    def get_active_equipment(self, map_id: str) -> dict:
        """Precomputed equipment GeoJSON. The plugin does not build the graph."""
        map_id = parse_uuid(
            map_id, code="BAD_MAP_ID", error="map_id must be a UUID"
        )
        return self.get_json(f"api/maps/{map_id}/optical/active")

    def get_feature(self, feature_id: str) -> dict:
        return self.get_json(f"api/features/{feature_id}")

    def get_optical(self, feature_id: str) -> dict:
        return self.get_json(f"api/features/{feature_id}/optical")

    def trace_fiber(
        self,
        fiber_id: str,
        *,
        side: str | int,
        lambda_nm: str | int | None = None,
    ) -> dict:
        params: dict[str, Any] = {"side": str(side)}
        if lambda_nm is not None and str(lambda_nm) != "":
            params["lambda"] = str(lambda_nm)
        return self.get_json(
            f"api/optical/fibers/{fiber_id}/trace", params=params
        )

    def get_asset(self, asset_id: str) -> tuple[bytes, str | None]:
        return self.get_bytes(f"api/assets/{asset_id}", accept="image/png")


def _parse_layer_ids(layers: str | None) -> list[str] | None:
    """None means 'all layers' (query omitted). A list is forwarded as-is."""
    if layers is None or layers.strip() == "":
        return None
    ids = [part.strip() for part in layers.split(",") if part.strip()]
    if not ids:
        return None
    for layer_id in ids:
        if not _UUID_RE.fullmatch(layer_id):
            raise MobileMapError(
                400,
                body={
                    "detail": {
                        "code": "BAD_LAYER_ID",
                        "error": "layers must be a comma-separated list of UUIDs",
                    }
                },
            )
    return ids


def line_tile_templates(
    tiles_url: str, map_id: str, version: str
) -> dict[str, str]:
    """Absolute Yandex tile URL templates for network/poles, 1x and @2x."""
    base = tiles_url.rstrip("/")
    prefix = f"{base}/api/maps/{map_id}/tiles/lines"

    def tmpl(layer: str, retina: bool) -> str:
        suffix = "@2x.webp" if retina else ".webp"
        return f"{prefix}/{layer}/{version}/%z/%x/%y{suffix}"

    return {
        "network": tmpl("network", False),
        "network_2x": tmpl("network", True),
        "poles": tmpl("poles", False),
        "poles_2x": tmpl("poles", True),
    }
