# netbox-mobilemap

Плагин NetBox: географическая карта оптической сети, схема коммутации узла и трассировка волокна.

Данные только из HTTP API [mobilemap](../../mobilemap/Agents.md). В PostGIS плагин не ходит. Объекты NetBox на карте не показываются. Это не расширение [netbox-map](../netbox-map): у того своя карта площадок на Leaflet.

| Требование | Значение |
|---|---|
| NetBox | 4.5+ |
| Python | 3.12+ |
| Модели / миграции | нет |

## Возможности

- список карт mobilemap и панель слоёв, как на полевой карте: оборудование, тайлы линий, GIS-слои
- подложка Яндекс Карт 2.1 и растровые тайлы линий (`network` / `poles`) с `tiles_url`
- точки текущего окна через прокси `/features` с теми же порогами zoom и фильтром слоёв, что у mobilemap
- карточка точки; схема коммутации для узлов с `optical: true`
- трассировка волокна и отрисовка пути на карте

Браузер не видит Basic-пароль mobilemap: JSON идёт через whitelist Django-прокси, тайлы линий браузер грузит сам.

## Установка

```bash
cd /opt/netbox && source venv/bin/activate
pip install -e /path/to/netbox-mobilemap
```

Фронт уже собран в `netbox_mobilemap/static/`. Пересборка после правок JS:

```bash
cd frontend
npm install
npm run build
```

Сборка использует алиас `@optical-scheme` → каталог `mobilemap/frontend/packages/optical-scheme` (относительный путь из Vite). Репозиторий mobilemap с вынесенным ядром схемы должен лежать рядом: `../mobilemap` относительно `work/netbox`.

В `configuration.py`:

```python
PLUGINS = [
    # ...
    'netbox_mobilemap',
]

PLUGINS_CONFIG = {
    'netbox_mobilemap': {
        'api_url': 'https://mobilemap.internal.example',   # Django → API (Basic)
        'tiles_url': 'https://mobilemap.public.example',   # браузер → WebP тайлы
        # Карта по умолчанию. Пусто — первая из GET /api/maps.
        'map_id': '00000000-0000-0000-0000-000000000000',
        'username': 'netbox-plugin',
        'password': 'CHANGE_ME',
        'yandex_maps_api_key': 'CHANGE_ME',  # ключ на origin NetBox
        'verify_ssl': True,
    },
}
```

Подробности, CSP и проверка: [docs/configuration.md](docs/configuration.md).

После изменения конфига — `collectstatic` (если нужно) и перезапуск NetBox.

## Разработка

```bash
python -m venv .venv
source .venv/bin/activate
pip install -e '.[test]'
pytest
```

Документация:

| Документ | Содержание |
|---|---|
| [docs/architecture.md](docs/architecture.md) | границы, потоки, контракт с mobilemap |
| [docs/plan.md](docs/plan.md) | этапы разработки |
| [docs/configuration.md](docs/configuration.md) | установка и PLUGINS_CONFIG |
