# Установка и настройка

Плагин `netbox_mobilemap` ставится рядом с [netbox-map](../../netbox-map/docs/index.md). Моделей и миграций нет. Источник данных — HTTP API [mobilemap](../../../mobilemap/Agents.md). В PostGIS плагин не ходит.

## Установка

```bash
cd /opt/netbox
source venv/bin/activate
pip install -e ~/Документы/work/netbox/netbox-mobilemap
```

Сборка фронта (один раз после клонирования или смены JS):

```bash
cd ~/Документы/work/netbox/netbox-mobilemap/frontend
npm install
npm run build
```

Сборка кладёт `map.js` и `map.css` в `netbox_mobilemap/static/`. Алиас `@optical-scheme` указывает на каталог в репозитории mobilemap — этап 1 из [plan.md](plan.md) должен быть уже выполнен.

В `configuration.py`:

```python
PLUGINS = [
    # ...
    'netbox_map',
    'netbox_mobilemap',
]

PLUGINS_CONFIG = {
    'netbox_mobilemap': {
        # Django → mobilemap (Basic). Из контейнера NetBox часто другой хост, чем у браузера.
        'api_url': 'https://mobilemap.internal.example',
        # Браузер → versioned WebP тайлы линий (без Basic).
        'tiles_url': 'https://mobilemap.public.example',
        # Карта по умолчанию, если пользователь ещё не выбирал. Пусто — первая из списка mobilemap.
        'map_id': '00000000-0000-0000-0000-000000000000',
        'username': 'netbox-plugin',
        'password': 'CHANGE_ME',
        # Ключ Яндекса, выписанный на origin NetBox (не ключ из /api/config mobilemap).
        'yandex_maps_api_key': 'CHANGE_ME',
        'verify_ssl': True,
    },
}
```

Секреты в репозиторий не класть. После правки `configuration.py` перезапустить NetBox / worker.

## CSP и ключ Яндекса

В Content-Security-Policy NetBox разрешите скрипт карт:

- `script-src` / `script-src-elem`: `https://api-maps.yandex.ru`
- при необходимости `connect-src` / `img-src` для тайлов Яндекса и вашего `tiles_url`

В кабинете разработчика Яндекса в ограничениях ключа укажите origin NetBox (схема + хост + порт), с которого открывается UI. Ключ из `GET /api/config` mobilemap для страницы плагина не подходит: он привязан к хосту mobilemap.

## Проверка

1. Войти обычным пользователем (не суперпользователь).
2. Верхнее меню **MobileMap** → **Оптическая карта**.
3. В DevTools: JSON идёт на `/plugins/mobilemap/proxy/...`, тайлы линий — на `tiles_url`, не через Django.
4. Произвольный путь вроде `/plugins/mobilemap/proxy/admin/` даёт 404 роутера Django, запроса наружу нет.
