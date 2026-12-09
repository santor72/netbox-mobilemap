# Архитектура

Плагин `netbox_mobilemap` показывает в NetBox ту же оптическую сеть, что и полевая карта mobilemap. Источник данных один: HTTP API mobilemap. В PostGIS плагин не ходит. Объекты NetBox, площадки и связь фичи mobilemap с устройством NetBox в эту версию не входят.

Репозиторий mobilemap: [Agents.md](../../../mobilemap/Agents.md). Каталог плагина: `~/Документы/work/netbox/netbox-mobilemap`, пакет `netbox_mobilemap`. NetBox 4.5+, Python 3.12+. Моделей у плагина нет.

Это не расширение [netbox-map](../../netbox-map/docs/index.md). У того плагина своя карта площадок на Leaflet, нарисованные `CablePath` и поэтажные планы. Оптическая сеть туда не встраивается.

## Контур

```
браузер NetBox
  ├─ Яндекс JS API 2.1          подложка и слои карты
  ├─ тайлы линий WebP           публичный URL mobilemap, без Basic
  └─ страница плагина
        └─ Django
              Basic, белый список ручек
              └─ API mobilemap (FastAPI)
                    └─ PostGIS / кэш тайлов
```

Браузер не видит пароль mobilemap и не получает произвольный URL. Django ходит только в перечисленные ниже ручки. Тайлы линий браузер грузит сам: у них нет Basic, доступ ограничивает сеть, версия зашита в путь. Контракт тайлов: [docs/line-tiles.md](../../../mobilemap/docs/line-tiles.md), обработчик [map_line_tile](../../../mobilemap/backend/app/api/routes.py).

Два базовых URL в настройках плагина, потому что из контейнера NetBox и из браузера хост mobilemap часто разный:

| Настройка | Кто использует |
|---|---|
| `api_url` | Django, запросы с Basic |
| `tiles_url` | браузер, только versioned WebP |
| `map_id` | карта по умолчанию, если в браузере ещё нет выбора |
| `username`, `password` | Basic к API |
| `yandex_maps_api_key` | ключ Яндекса для origin NetBox |
| `verify_ssl` | проверка TLS на стороне Django |

Ключ Яндекса из [GET /api/config](../../../mobilemap/backend/app/api/routes.py) в браузер не отдаётся. Этот ключ выписан на хост mobilemap. Страница NetBox использует свой ключ из `PLUGINS_CONFIG`. В CSP NetBox разрешён `https://api-maps.yandex.ru`. В ограничениях ключа указан origin NetBox.

Страница доступна любому вошедшему пользователю. Отдельной модели и объектных прав нет.

## Карта

Движок — Яндекс Карты 2.1, как у полевого клиента [createYandex21Provider](../../../mobilemap/frontend/src/map/yandex21.ts). API 3 не используется: растровые тайлы линий для него не сделаны ([docs/line-tiles.md](../../../mobilemap/docs/line-tiles.md), раздел «Вне скоупа»).

Плагин не подключает весь провайдер `yandex21.ts`. Там бюджет точек, diff ObjectManager и режим vector/raster полевой страницы. На странице NetBox свой тонкий клиент с тем же контрактом слоёв:

- подложка Яндекса, без контрола геолокации;
- слой `network` и слой `poles` через `ymaps.Layer`;
- `projection: ymaps.projection.sphericalMercator` и `tileTransparent: true`, иначе тайлы EPSG:3857 смещаются по широте (комментарий в `applyRasterLayers`);
- шаблон URL как [lineTileTemplate](../../../mobilemap/frontend/src/map/yandex21.ts): `/api/maps/{mapId}/tiles/lines/{layer}/{version}/%z/%x/%y.webp`, при `devicePixelRatio >= 1.5` суффикс `@2x`;
- «Сеть (линии)» включена, «Линии столбов» выключены, пока пользователь их не включит. Оба состояния помнятся отдельно для каждой карты.

Список карт — [GET /api/maps](../../../mobilemap/backend/app/api/routes.py). Если карт больше одной, в тулбаре селект. Выбор и набор слоёв пишутся в `localStorage` этой страницы. `map_id` из настроек — стартовая карта (приоритетнее сохранённого выбора); если `/maps` недоступен, плагин открывает только её.

Панель «Слои» повторяет полевую карту: чекбокс «Оборудование», тайлы линий, затем GIS-слои из [GET /api/maps/{map_id}/layers](../../../mobilemap/backend/app/api/routes.py). По умолчанию выключены слои, чьи имена есть в `line_tile_poles_layer_names`. Пока включено «Оборудование», остальные чекбоксы заблокированы и тайлы линий скрыты.

Версию тайлов Django читает из [GET /api/maps/{map_id}/tiles/meta](../../../mobilemap/backend/app/api/routes.py) в момент выбора карты и отдаёт браузеру готовые шаблоны URL, `z_min` и `z_max`. Сырой meta наружу не копируется. После `--tiles-only` новая версия подхватывается при следующем выборе карты.

Стартовый вид — сохранённый viewport этой карты, иначе [GET /api/maps/{map_id}/bounds](../../../mobilemap/backend/app/api/routes.py). Геолокация не используется.

Линии из ответа `/features` на карту не попадают. В режиме `LINE_RENDER=raster` сервер и так отдаёт линии пустым списком ([docs/line-tiles.md](../../../mobilemap/docs/line-tiles.md)). Плагин всегда рисует линии тайлами.

## Точки

Набор точек и кликабельность определяет mobilemap. Плагин передаёт текущие `bbox` и `zoom` и рисует то, что вернулось.

Запрос: [GET /api/maps/{map_id}/features](../../../mobilemap/backend/app/api/routes.py) с `bbox=west,south,east,north`, `zoom` и, если включены не все GIS-слои, `layers` — список id через запятую. Все слои включены — параметр не передаётся, как в полевом клиенте. Ни один слой не включён — точки не запрашиваются. Отбор на сервере:

1. allowlist значков по zoom — [Settings.point_overview_allowlist](../../../mobilemap/backend/app/config.py);
2. сетка `GIS_MAX_POINT_COUNT`, пока zoom не выше `GIS_POINT_FIXED_SIZE_MAX_ZOOM` — [process_feature_collection](../../../mobilemap/backend/app/data/processing.py);
3. кликабельность — [Settings.points_interactive_at_zoom](../../../mobilemap/backend/app/config.py) и то же правило на клиенте [pointsInteractiveAtZoom](../../../mobilemap/frontend/src/api/client.ts).

Смысл порогов записан в [docs/points.md](../../../mobilemap/docs/points.md). Кратко: ниже `GIS_POINT_DETAIL_ZOOM` видны только `GIS_POINT_OVERVIEW_ICONS`, со среднего порога к ним добавляется `GIS_POINT_OVERVIEW_ICONS_SECOND`, с detail-zoom приходят все точки. Пока действует allowlist, пришедшие точки кликабельны. Если allowlist пуст, клик включается только с detail-zoom. Флага кликабельности в GeoJSON нет, поэтому плагин читает пороги из `/api/config` и считает их той же функцией, а не выводит из факта «точка пришла».

Плагин не фильтрует ответ повторно и не дорисовывает узлы, которых в коллекции нет. При `meta.points_thinned` или `thinned` страница показывает, что окно неполное. Второй запрос «добрать спрятанные» не делается.

Обновление окна: событие `actionend`, пауза 280 мс, отмена предыдущего запроса. Так устроен полевой клиент в [yandex21.ts](../../../mobilemap/frontend/src/map/yandex21.ts).

Значок точки — `properties.style.iconId`. Файл: [GET /api/assets/{asset_id}](../../../mobilemap/backend/app/api/routes.py), через прокси плагина. Размер берётся из `point_icon_size`, `point_circle_size` и `icon_fixed` в `/api/config`. Свой набор значков и своя иерархия узлов не вводятся.

Клик по кликабельной точке открывает карточку [GET /api/features/{feature_id}](../../../mobilemap/backend/app/api/routes.py). Кнопка схемы есть только при `optical: true`. Этот флаг ставится по наличию строки в `optical_nodes` ([has_optical_node](../../../mobilemap/backend/app/optics/store.py)).

## Схема коммутации

Схема — не слой карты. Это чертёж узла в его ширине и высоте, не в долготе и широте. Полевой экран уже разделён так: SVG-панель и отдельно геометрия трассы.

Данные: [GET /api/features/{feature_id}/optical](../../../mobilemap/backend/app/api/routes.py). Сборка JSON: [scheme_for_feature](../../../mobilemap/backend/app/optics/store.py) и [node_scheme](../../../mobilemap/backend/app/optics/network.py). Тип ответа описан как `OpticalScheme` в [client.ts](../../../mobilemap/frontend/src/api/client.ts). Запись схемы через плагин не делается (`canEdit: false`).

Общий код живёт в mobilemap и не знает про DOM:

| Модуль | Что остаётся общим |
|---|---|
| [palette.ts](../../../mobilemap/frontend/src/optics/palette.ts) | цвет волокна по коду |
| [reach.ts](../../../mobilemap/frontend/src/optics/reach.ts) | обход кроссировок внутри узла до волокон |
| раскладка из [schemeView.ts](../../../mobilemap/frontend/src/optics/schemeView.ts) | `layout`, шаг ряда, глубина полосы кабеля, `splicePath`, ребро торца |
| типы из [client.ts](../../../mobilemap/frontend/src/api/client.ts) | `OpticalScheme`, `FiberTrace` |

Перед страницей плагина эта чистая часть выносится в каталог, который оба Vite подключают алиасом. Полевая [renderOpticalScheme](../../../mobilemap/frontend/src/optics/schemeView.ts) остаётся оболочкой mobilemap: панель, масштаб, «Закрыть». У плагина своя оболочка: колонка рядом с картой и тема NetBox. Оболочки не общие. Копия `schemeView.ts` в плагин не кладётся.

Оборудование, сплиттеры, кроссы и муксы остаются фигурами схемы. На карту отдельными маркерами они не выносятся: координата у них одна, родительского узла. Выгрузка для ETL [GET /api/optical/devices](../../../mobilemap/backend/app/api/routes.py) плагином не используется.

## Слой «Оборудование»

Чекбокс показывает коллекцию, уже посчитанную при синхронизации: [GET /api/maps/{map_id}/optical/active](../../../mobilemap/backend/app/api/routes.py). Плагин не строит граф и не трассирует волокна. Патчкордов в ответе нет, и плагин их не дорисовывает.

`meta.ready == false` — слой ещё не посчитан, на карту ничего из этой коллекции не кладётся. Пока чекбокс включён, тайлы линий, опоры, точки `/features` и трасса волокна скрыты. Выключение возвращает их и не двигает камеру.

Точка — одна на узел. Подпись `properties.title`, клик открывает `properties.clickId`, цвет `properties.style.iconColor`. Линия — кабель, цвет `properties.style.lineColor`. Подпись чёрная, без заливки. Порог берётся из `equipment_label_min_zoom` в `/api/config`: с этого зума текст виден всегда, ниже — тот же `title` по наведению на точку.

Карточка — [GET /api/features/{clickId}](../../../mobilemap/backend/app/api/routes.py): название и список `devices`. Схема по-прежнему [GET /api/features/{id}/optical](../../../mobilemap/backend/app/api/routes.py).

## Трассировка

Клик по волокну или порту в схеме вызывает [GET /api/optical/fibers/{fiber_id}/trace](../../../mobilemap/backend/app/api/routes.py) с `side` 1 или 2. Разбор графа: [trace_fiber](../../../mobilemap/backend/app/optics/network.py). Геометрия хопов добавляется в [trace_fiber_shapes](../../../mobilemap/backend/app/optics/store.py): линия кабеля из `features`, а если её нет — прямая между узлами и `properties.schematic: true`.

На карту кладётся массив `shapes`. Полевой образец — [setFiberPath](../../../mobilemap/frontend/src/map/yandex21.ts): точки и линии отдельным ObjectManager, прямая без геометрии кабеля рисуется пунктиром, карта подгоняет границы под путь. Пока трасса включена, точки хопов видны даже если `/features` их в этом окне не отдал. Сброс трассы удаляет только этот слой.

## Прокси

Каждый метод ниже существует в mobilemap. Плагин повторяет путь и query, подставляет Basic и возвращает статус и тело. Иного пути нет.

| Назначение | Источник |
|---|---|
| Пороги точек, размеры значков, режим линий, диапазон zoom тайлов | [GET /api/config](../../../mobilemap/backend/app/api/routes.py) |
| Список карт | [GET /api/maps](../../../mobilemap/backend/app/api/routes.py) |
| GIS-слои выбранной карты | [GET /api/maps/{map_id}/layers](../../../mobilemap/backend/app/api/routes.py) |
| Стартовые границы | [GET /api/maps/{map_id}/bounds](../../../mobilemap/backend/app/api/routes.py) |
| Версия тайлов (браузеру уходят только шаблоны URL) | [GET /api/maps/{map_id}/tiles/meta](../../../mobilemap/backend/app/api/routes.py) |
| Точки окна, опционально `layers` | [GET /api/maps/{map_id}/features](../../../mobilemap/backend/app/api/routes.py) |
| Карточка и флаг схемы | [GET /api/features/{feature_id}](../../../mobilemap/backend/app/api/routes.py) |
| Схема узла | [GET /api/features/{feature_id}/optical](../../../mobilemap/backend/app/api/routes.py) |
| Трасса волокна | [GET /api/optical/fibers/{fiber_id}/trace](../../../mobilemap/backend/app/api/routes.py) |
| Слой «Оборудование», готовый GeoJSON | [GET /api/maps/{map_id}/optical/active](../../../mobilemap/backend/app/api/routes.py) |
| PNG значка | [GET /api/assets/{asset_id}](../../../mobilemap/backend/app/api/routes.py) |
| WebP линий, без Basic, браузер ходит сам | [GET /api/maps/{map_id}/tiles/lines/...](../../../mobilemap/backend/app/api/routes.py) |

`map_id` в прокси берётся из query браузера (UUID). Если query пуст — подставляется `map_id` из `PLUGINS_CONFIG`. Иной идентификатор отклоняется до запроса в mobilemap.

## Вне этой версии

- маркеры площадок, устройств и кабелей NetBox, связь с `feature_id`;
- MapLibre, векторные тайлы MVT, повтор векторных линий из `/features`;
- перенос полевого провайдера [yandex21.ts](../../../mobilemap/frontend/src/map/yandex21.ts) целиком;
- редактирование схемы, sync, классификация линий;
- своя политика точек вместо [docs/points.md](../../../mobilemap/docs/points.md);
- карта площадок и `CablePath` из netbox-map.
