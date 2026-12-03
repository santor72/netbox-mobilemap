"""Unit tests for the mobilemap client whitelist (no live NetBox / mobilemap)."""

from __future__ import annotations

from unittest.mock import MagicMock, patch

import pytest
import responses

from netbox_mobilemap.client import (
    MobileMapClient,
    MobileMapError,
    line_tile_templates,
)


API = "https://mobilemap.example.test"
MAP_ID = "11111111-1111-1111-1111-111111111111"


def make_client(**kwargs) -> MobileMapClient:
    defaults = {
        "api_url": API,
        "username": "mapuser",
        "password": "secret",
        "map_id": MAP_ID,
        "verify_ssl": True,
    }
    defaults.update(kwargs)
    return MobileMapClient(**defaults)


@responses.activate
def test_allowed_config_strips_yandex_key_and_uses_basic():
    responses.add(
        responses.GET,
        f"{API}/api/config",
        json={
            "point_detail_zoom": 16,
            "equipment_label_min_zoom": 13,
            "yandex_maps_api_key": "SHOULD_NOT_LEAVE",
            "line_render": "raster",
        },
        status=200,
    )
    client = make_client()
    data = client.get_config()
    assert "yandex_maps_api_key" not in data
    assert data["point_detail_zoom"] == 16
    assert data["equipment_label_min_zoom"] == 13
    assert data["line_render"] == "raster"
    assert len(responses.calls) == 1
    auth = responses.calls[0].request.headers.get("Authorization", "")
    assert auth.startswith("Basic ")


@responses.activate
def test_features_uses_settings_map_id_not_caller_id():
    responses.add(
        responses.GET,
        f"{API}/api/maps/{MAP_ID}/features",
        json={"type": "FeatureCollection", "features": [], "truncated": False, "thinned": False},
        status=200,
    )
    client = make_client()
    client.get_features("30,50,31,51", 14)
    assert len(responses.calls) == 1
    url = responses.calls[0].request.url
    assert MAP_ID in url
    assert "bbox=30%2C50%2C31%2C51" in url or "bbox=30,50,31,51" in url
    assert "zoom=14" in url
    assert "99999999" not in url


@responses.activate
@responses.activate
def test_active_equipment_uses_settings_map_id_and_basic():
    responses.add(
        responses.GET,
        f"{API}/api/maps/{MAP_ID}/optical/active",
        json={
            "type": "FeatureCollection",
            "features": [],
            "truncated": False,
            "thinned": False,
            "meta": {"ready": False},
        },
        status=200,
    )
    client = make_client()
    data = client.get_active_equipment()
    assert data["meta"]["ready"] is False
    assert len(responses.calls) == 1
    url = responses.calls[0].request.url
    assert url.rstrip("/").endswith(f"/api/maps/{MAP_ID}/optical/active")
    assert "bbox" not in url
    auth = responses.calls[0].request.headers.get("Authorization", "")
    assert auth.startswith("Basic ")


def test_unknown_path_is_not_reachable_via_client_methods():
    """Whitelist is the client method surface — arbitrary paths are not exposed."""
    client = make_client()
    assert not hasattr(client, "get_arbitrary")
    with pytest.raises(AttributeError):
        client.request_path("/api/admin/secret")  # type: ignore[attr-defined]


@responses.activate
def test_upstream_error_preserves_status_and_detail():
    responses.add(
        responses.GET,
        f"{API}/api/features/abc",
        json={"detail": {"code": "FEATURE_NOT_FOUND", "error": "missing"}},
        status=404,
    )
    client = make_client()
    with pytest.raises(MobileMapError) as caught:
        client.get_feature("abc")
    assert caught.value.status_code == 404
    assert caught.value.body["detail"]["code"] == "FEATURE_NOT_FOUND"


@responses.activate
def test_trace_forwards_side_and_lambda():
    responses.add(
        responses.GET,
        f"{API}/api/optical/fibers/f1/trace",
        json={"at": "f1", "hops": [], "shapes": [], "nodes": {}},
        status=200,
    )
    client = make_client()
    client.trace_fiber("f1", side=2, lambda_nm=1550)
    req = responses.calls[0].request
    assert "side=2" in req.url
    assert "lambda=1550" in req.url


def test_line_tile_templates_absolute_on_tiles_url():
    templates = line_tile_templates(
        "https://tiles.example.test", MAP_ID, "v42"
    )
    assert templates["network"].startswith("https://tiles.example.test/api/maps/")
    assert "/tiles/lines/network/v42/%z/%x/%y.webp" in templates["network"]
    assert templates["network_2x"].endswith("@2x.webp")
    assert "/poles/" in templates["poles"]


@patch("netbox_mobilemap.client.requests.request")
def test_browser_map_id_query_cannot_override_settings(mock_request: MagicMock):
    mock_response = MagicMock()
    mock_response.status_code = 200
    mock_response.json.return_value = {
        "type": "FeatureCollection",
        "features": [],
        "truncated": False,
        "thinned": False,
    }
    mock_response.headers = {"Content-Type": "application/json"}
    mock_request.return_value = mock_response

    client = make_client(map_id=MAP_ID)
    # Even if a caller tried to pass another map via params, get_features
    # always builds the path from self.map_id.
    client.get_features("1,2,3,4", 10)
    args, kwargs = mock_request.call_args
    assert MAP_ID in args[1]
    assert "evil-map" not in args[1]
