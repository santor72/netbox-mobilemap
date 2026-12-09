from typing import ClassVar

try:
    from netbox.plugins import PluginConfig
except ModuleNotFoundError:  # pragma: no cover — unit tests without NetBox
    config = None
else:

    class MobileMapConfig(PluginConfig):
        name = "netbox_mobilemap"
        verbose_name = "MobileMap"
        description = "Географическая карта оптической сети из mobilemap"
        version = "0.1.1"
        base_url = "mobilemap"
        min_version = "4.5.0"
        default_settings: ClassVar = {
            "api_url": "",
            "tiles_url": "",
            "map_id": "",
            "username": "",
            "password": "",
            "yandex_maps_api_key": "",
            "verify_ssl": True,
        }

    config = MobileMapConfig

# Defaults shared with settings.py / tests when PluginConfig is unavailable.
DEFAULT_SETTINGS = {
    "api_url": "",
    "tiles_url": "",
    "map_id": "",
    "username": "",
    "password": "",
    "yandex_maps_api_key": "",
    "verify_ssl": True,
}
