from netbox.plugins import PluginMenu, PluginMenuItem

menu = PluginMenu(
    label="MobileMap",
    groups=(
        (
            "Карта",
            (
                PluginMenuItem(
                    link="plugins:netbox_mobilemap:map",
                    link_text="Оптическая карта",
                ),
            ),
        ),
    ),
    icon_class="mdi mdi-map",
)
