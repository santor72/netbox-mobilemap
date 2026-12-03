"""Read PLUGINS_CONFIG['netbox_mobilemap'] with defaults from PluginConfig."""

from __future__ import annotations

from django.conf import settings

from netbox_mobilemap import DEFAULT_SETTINGS, config as plugin_config


def get_plugin_settings() -> dict:
    configured = getattr(settings, "PLUGINS_CONFIG", {}).get("netbox_mobilemap", {})
    defaults = (
        dict(plugin_config.default_settings)
        if plugin_config is not None
        else dict(DEFAULT_SETTINGS)
    )
    defaults.update(configured or {})
    return defaults
