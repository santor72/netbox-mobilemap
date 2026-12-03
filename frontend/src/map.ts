import {
  api,
  pointPixelSize,
  pointsInteractiveAtZoom,
  type AppConfig,
  type MapFeature,
  type PageConfig,
} from "./api";

declare global {
  interface Window {
    ymaps: any;
  }
}

export type Viewport = {
  bbox: [number, number, number, number];
  zoom: number;
};

const VIEW_KEY = "netbox_mobilemap.viewport";

function loadYmaps(apiKey: string): Promise<void> {
  if (window.ymaps) return window.ymaps.ready();
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `https://api-maps.yandex.ru/2.1/?apikey=${encodeURIComponent(apiKey)}&lang=ru_RU`;
    script.async = true;
    script.onload = () => {
      window.ymaps.ready(() => resolve());
    };
    script.onerror = () => reject(new Error("Failed to load Yandex Maps API"));
    document.head.appendChild(script);
  });
}

function circleIconHref(color: string, size: number): string {
  const radius = size / 2;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">` +
    `<circle cx="${radius}" cy="${radius}" r="${Math.max(0.5, radius - 1)}" fill="${color}" stroke="#ffffff" stroke-width="2"/>` +
    `</svg>`;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

const iconCache = new Map<string, Promise<string>>();

async function iconHrefAtSize(assetId: string, sizePx: number): Promise<string> {
  const size = Math.max(1, Math.round(sizePx));
  const key = `${assetId}@${size}`;
  const cached = iconCache.get(key);
  if (cached) return cached;
  const pending = (async () => {
    const response = await fetch(api.assetUrl(assetId), {
      credentials: "same-origin",
      headers: { Accept: "image/png" },
    });
    if (!response.ok) throw new Error("icon fetch failed");
    const blob = await response.blob();
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      return URL.createObjectURL(blob);
    }
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(bitmap, 0, 0, size, size);
    bitmap.close();
    const out = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/png"),
    );
    if (!out) return URL.createObjectURL(blob);
    return URL.createObjectURL(out);
  })().catch((err) => {
    iconCache.delete(key);
    throw err;
  });
  iconCache.set(key, pending);
  return pending;
}

export type MapController = {
  setPolesVisible: (visible: boolean) => void;
  setFiberPath: (
    features: Array<{
      type: "Feature";
      geometry: { type: string; coordinates: number[] | number[][] };
      properties?: Record<string, unknown>;
    }> | null,
  ) => void;
  clearFiberPath: (restoreViewport?: Viewport | null) => void;
  getViewport: () => Viewport;
  destroy: () => void;
};

export async function createMap(options: {
  container: HTMLElement;
  page: PageConfig;
  config: AppConfig;
  onPointClick: (featureId: string) => void;
  onThinned: (thinned: boolean) => void;
  onStatus: (text: string) => void;
}): Promise<MapController> {
  const { container, page, config, onPointClick, onThinned, onStatus } = options;
  await loadYmaps(page.yandex_maps_api_key);

  const map = new window.ymaps.Map(
    container,
    {
      center: [55.75, 37.62],
      zoom: 11,
      controls: ["zoomControl"],
    },
    { yandexMapDisablePoiInteractivity: true },
  );

  const pointsOm = new window.ymaps.ObjectManager({
    clusterize: false,
    syncOverlayInit: false,
  });
  const fiberOm = new window.ymaps.ObjectManager({
    clusterize: false,
    syncOverlayInit: false,
  });
  map.geoObjects.add(pointsOm);
  map.geoObjects.add(fiberOm);

  let networkLayer: any = null;
  let polesLayer: any = null;
  let polesVisible = false;
  let debounceTimer: number | null = null;
  let abort: AbortController | null = null;
  let generation = 0;
  let savedBeforeTrace: Viewport | null = null;

  const getViewport = (): Viewport => {
    const b = map.getBounds();
    const zoom = map.getZoom();
    return {
      bbox: [b[0][1], b[0][0], b[1][1], b[1][0]],
      zoom: Math.round(zoom),
    };
  };

  const persistView = () => {
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify(getViewport()));
    } catch {
      /* ignore */
    }
  };

  const applyRasterLayers = () => {
    if (networkLayer) {
      map.layers.remove(networkLayer);
      networkLayer = null;
    }
    if (polesLayer) {
      map.layers.remove(polesLayer);
      polesLayer = null;
    }
    const templates = page.tile_templates;
    if (!templates) return;
    const retina = window.devicePixelRatio >= 1.5;
    const layerOpts = {
      tileTransparent: true,
      projection: window.ymaps.projection.sphericalMercator,
    };
    networkLayer = new window.ymaps.Layer(
      retina ? templates.network_2x : templates.network,
      layerOpts,
    );
    map.layers.add(networkLayer);
    if (polesVisible) {
      polesLayer = new window.ymaps.Layer(
        retina ? templates.poles_2x : templates.poles,
        layerOpts,
      );
      map.layers.add(polesLayer);
    }
  };
  applyRasterLayers();

  const restoreOrBounds = () => {
    let restored: Viewport | null = null;
    try {
      const raw = localStorage.getItem(VIEW_KEY);
      if (raw) restored = JSON.parse(raw) as Viewport;
    } catch {
      restored = null;
    }
    if (
      restored &&
      Array.isArray(restored.bbox) &&
      restored.bbox.length === 4 &&
      Number.isFinite(restored.zoom)
    ) {
      const [west, south, east, north] = restored.bbox;
      map.setCenter(
        [(south + north) / 2, (west + east) / 2],
        restored.zoom,
        { duration: 0 },
      );
      return;
    }
    if (page.bounds) {
      const { xmin, ymin, xmax, ymax } = page.bounds;
      map.setBounds(
        [
          [ymin, xmin],
          [ymax, xmax],
        ],
        { checkZoomRange: true, duration: 0 },
      );
    }
  };
  restoreOrBounds();

  const featureToObject = (feature: MapFeature, interactive: boolean, size: number) => {
    const style = feature.properties.style ?? {};
    const [lon, lat] = feature.geometry.coordinates as number[];
    const color = style.iconColor ?? "#3388ff";
    const hasIcon = Boolean(style.iconId);
    return {
      type: "Feature",
      id: feature.id,
      geometry: { type: "Point", coordinates: [lat, lon] },
      properties: {
        featureId: feature.id,
        title: feature.properties.title ?? "",
        iconId: style.iconId ? String(style.iconId) : null,
        iconColor: color,
        hasIcon,
        size,
      },
      options: {
        hasBalloon: false,
        hasHint: false,
        openBalloonOnClick: false,
        cursor: interactive ? "pointer" : "default",
        interactiveZIndex: interactive,
        iconLayout: "default#image",
        iconImageHref: circleIconHref(color, size),
        iconImageSize: [size, size],
        iconImageOffset: [-size / 2, -size / 2],
      },
    };
  };

  const refreshFeatures = async () => {
    const vp = getViewport();
    persistView();
    const interactive = pointsInteractiveAtZoom(config, vp.zoom);
    const bbox = vp.bbox.join(",");
    abort?.abort();
    abort = new AbortController();
    const gen = ++generation;
    onStatus("Загрузка точек…");
    try {
      const data = await api.getFeatures(bbox, vp.zoom, abort.signal);
      if (gen !== generation) return;
      const thinned = Boolean(
        data.thinned || data.meta?.points_thinned,
      );
      onThinned(thinned);

      const points = data.features.filter((f) => f.geometry.type === "Point");
      const objects = points.map((f) => {
        const style = f.properties.style ?? {};
        const size = pointPixelSize(
          vp.zoom,
          config,
          style,
          Boolean(style.iconId),
        );
        return featureToObject(f, interactive, size);
      });

      const iconJobs = new Map<string, { id: string; size: number }>();
      for (const obj of objects) {
        if (obj.properties.iconId) {
          iconJobs.set(`${obj.properties.iconId}:${obj.properties.size}`, {
            id: obj.properties.iconId,
            size: obj.properties.size,
          });
        }
      }
      const hrefByKey = new Map<string, string>();
      await Promise.all(
        [...iconJobs.values()].map(async ({ id, size }) => {
          try {
            hrefByKey.set(`${id}:${size}`, await iconHrefAtSize(id, size));
          } catch {
            /* circle fallback already set */
          }
        }),
      );
      if (gen !== generation) return;

      for (const obj of objects) {
        if (!obj.properties.iconId) continue;
        const href = hrefByKey.get(
          `${obj.properties.iconId}:${obj.properties.size}`,
        );
        if (href) obj.options.iconImageHref = href;
      }

      pointsOm.removeAll();
      if (objects.length) pointsOm.add(objects);
      onStatus("");
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      onStatus(err instanceof Error ? err.message : "Ошибка загрузки точек");
    }
  };

  pointsOm.objects.events.add("click", (e: any) => {
    const objectId = e.get("objectId");
    const obj = pointsOm.objects.getById(objectId);
    const cursor = obj?.options?.cursor;
    if (cursor !== "pointer") return;
    const featureId = obj?.properties?.featureId ?? objectId;
    onPointClick(String(featureId));
  });

  map.events.add("actionend", () => {
    if (debounceTimer) window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => {
      void refreshFeatures();
    }, 280);
  });

  void refreshFeatures();

  const setFiberPath: MapController["setFiberPath"] = (features) => {
    fiberOm.removeAll();
    if (!features?.length) return;
    if (!savedBeforeTrace) savedBeforeTrace = getViewport();
    const objects: any[] = [];
    const bounds: number[][] = [];
    for (const f of features) {
      const g = f.geometry;
      if (!g) continue;
      if (g.type === "Point" && Array.isArray(g.coordinates)) {
        const [lon, lat] = g.coordinates as number[];
        bounds.push([lat, lon]);
        objects.push({
          type: "Feature",
          id: `fp-${f.properties?.id ?? objects.length}`,
          geometry: { type: "Point", coordinates: [lat, lon] },
          properties: {},
          options: { preset: "islands#orangeCircleDotIcon" },
        });
      } else if (g.type === "LineString" && Array.isArray(g.coordinates)) {
        const coords = (g.coordinates as number[][]).map(([lon, lat]) => {
          bounds.push([lat, lon]);
          return [lat, lon];
        });
        objects.push({
          type: "Feature",
          id: `fl-${f.properties?.id ?? objects.length}`,
          geometry: { type: "LineString", coordinates: coords },
          properties: {},
          options: {
            strokeColor: "#ff6d00",
            strokeWidth: 6,
            strokeOpacity: 0.9,
            strokeStyle: f.properties?.schematic ? "dot" : "solid",
          },
        });
      }
    }
    if (objects.length) fiberOm.add(objects);
    if (bounds.length >= 2) {
      try {
        map.setBounds(window.ymaps.util.bounds.fromPoints(bounds), {
          checkZoomRange: true,
          zoomMargin: 48,
        });
      } catch {
        /* ignore */
      }
    }
  };

  return {
    setPolesVisible(visible: boolean) {
      polesVisible = visible;
      applyRasterLayers();
    },
    setFiberPath,
    clearFiberPath(restore) {
      fiberOm.removeAll();
      const target = restore ?? savedBeforeTrace;
      savedBeforeTrace = null;
      if (target) {
        const [west, south, east, north] = target.bbox;
        map.setCenter(
          [(south + north) / 2, (west + east) / 2],
          target.zoom,
          { duration: 0 },
        );
      }
    },
    getViewport,
    destroy() {
      abort?.abort();
      if (debounceTimer) window.clearTimeout(debounceTimer);
      map.destroy();
    },
  };
}
