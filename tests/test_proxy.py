"""Unit tests for the mobilemap client whitelist (no live NetBox / mobilemap)."""

from __future__ import annotations

from unittest.mock import MagicMock, patch

import pytest
import responses

from netbox_mobilemap.client import (
    MobileMapClient,
    MobileMapError,
    line_tile_templates,
    parse_uuid,
)


API = "https://mobilemap.example.test"
MAP_ID = "11111111-1111-1111-1111-111111111111"


LAYER_ID = "22222222-2222-2222-2222-222222222222"


def make_client(**kwargs) -> MobileMapClient:
    defaults = {
        "api_url": API,
        "username": "mapuser",
        "password": "secret",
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
def test_features_forwards_map_id_bbox_zoom_and_layers():
    responses.add(
        responses.GET,
        f"{API}/api/maps/{MAP_ID}/features",
        json={"type": "FeatureCollection", "features": [], "truncated": False, "thinned": False},
        status=200,
    )
    client = make_client()
    client.get_features(MAP_ID, "30,50,31,51", 14, layers=LAYER_ID)
    assert len(responses.calls) == 1
    url = responses.calls[0].request.url
    assert f"/api/maps/{MAP_ID}/features" in url
    assert "bbox=30%2C50%2C31%2C51" in url or "bbox=30,50,31,51" in url
    assert "zoom=14" in url
    assert f"layers={LAYER_ID}" in url


@responses.activate
def test_features_omits_layers_when_unset():
    responses.add(
        responses.GET,
        f"{API}/api/maps/{MAP_ID}/features",
        json={"type": "FeatureCollection", "features": [], "truncated": False, "thinned": False},
        status=200,
    )
    make_client().get_features(MAP_ID, "30,50,31,51", 14)
    assert "layers=" not in responses.calls[0].request.url


@responses.activate
def test_list_maps_and_layers():
    responses.add(
        responses.GET,
        f"{API}/api/maps",
        json={"rows": [{"id": MAP_ID, "name": "Чехов"}]},
        status=200,
    )
    responses.add(
        responses.GET,
        f"{API}/api/maps/{MAP_ID}/layers",
        json={"rows": [{"id": LAYER_ID, "name": "Муфты", "position": 1, "count": 3, "version": 1}]},
        status=200,
    )
    client = make_client()
    maps = client.list_maps()
    layers = client.list_layers(MAP_ID)
    assert maps["rows"][0]["name"] == "Чехов"
    assert layers["rows"][0]["id"] == LAYER_ID
    assert len(responses.calls) == 2


def test_parse_uuid_accepts_canonical_id():
    assert parse_uuid(MAP_ID, code="BAD_MAP_ID", error="x") == MAP_ID


def test_bad_map_id_does_not_leave_the_process():
    client = make_client()
    with patch("netbox_mobilemap.client.requests.request") as mock_request:
        with pytest.raises(MobileMapError) as caught:
            client.get_features("../admin", "1,2,3,4", 10)
        assert caught.value.status_code == 400
        assert caught.value.body["detail"]["code"] == "BAD_MAP_ID"
        mock_request.assert_not_called()
        with pytest.raises(MobileMapError) as layers_caught:
            client.list_layers("not-a-uuid")
        assert layers_caught.value.body["detail"]["code"] == "BAD_MAP_ID"
        mock_request.assert_not_called()


def test_bad_layer_id_does_not_leave_the_process():
    client = make_client()
    with patch("netbox_mobilemap.client.requests.request") as mock_request:
        with pytest.raises(MobileMapError) as caught:
            client.get_features(MAP_ID, "1,2,3,4", 10, layers="nope")
        assert caught.value.status_code == 400
        assert caught.value.body["detail"]["code"] == "BAD_LAYER_ID"
        mock_request.assert_not_called()


@responses.activate
def test_active_equipment_uses_given_map_id_and_basic():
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
    data = client.get_active_equipment(MAP_ID)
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
def test_features_path_is_the_uuid_passed_by_the_caller(mock_request: MagicMock):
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

    other = "33333333-3333-3333-3333-333333333333"
    make_client().get_features(other, "1,2,3,4", 10)
    args, _kwargs = mock_request.call_args
    assert other in args[1]
    assert MAP_ID not in args[1]
