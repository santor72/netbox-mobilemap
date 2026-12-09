import {
  api,
  pointPixelSize,
  pointsInteractiveAtZoom,
  type AppConfig,
  type Bounds,
  type MapFeature,
  type PageConfig,
  type TileTemplates,
} from "./api";
import { saveViewport, type Viewport } from "./storage";

export type { Viewport };

declare global {
  interface Window {
    ymaps: any;
  }
}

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

function cssColor(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const color = value.trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(color) ? color : fallback;
}

function equipmentCaption(title: string | undefined): string {
  return (title ?? "").replace(/\s+/g, " ").trim();
}

/** Visible from equipment_label_min_zoom upward. Below that the same text is a hint. */
function equipmentLabelText(
  caption: string,
  zoom: number,
  minZoom: number | undefined,
): string {
  if (!caption || minZoom == null || !Number.isFinite(minZoom) || zoom < minZoom) {
    return "";
  }
  return caption;
}

function finiteNumber(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function uniqueObjectId(raw: string, seen: Map<string, number>): string {
  const n = seen.get(raw) ?? 0;
  seen.set(raw, n + 1);
  return n === 0 ? raw : `${raw}#${n}`;
}

let equipmentLabelLayout: any = null;
let equipmentHintLayout: any = null;

function getEquipmentLabelLayout(): any {
  if (!equipmentLabelLayout && window.ymaps?.templateLayoutFactory) {
    equipmentLabelLayout = window.ymaps.templateLayoutFactory.createClass(
      '<div class="nmm-eq-pin">' +
        '<div class="nmm-eq-pin__dot" style="width:$[properties.mmSize]px;height:$[properties.mmSize]px;background:$[properties.mmDot];"></div>' +
        '{% if properties.mmLabel %}<div class="nmm-eq-pin__label">$[properties.mmLabel]</div>{% endif %}' +
        "</div>",
    );
  }
  return equipmentLabelLayout;
}

function getEquipmentHintLayout(): any {
  if (!equipmentHintLayout && window.ymaps?.templateLayoutFactory) {
    equipmentHintLayout = window.ymaps.templateLayoutFactory.createClass(
      '<div class="nmm-eq-hint">$[properties.hintContent]</div>',
    );
  }
  return equipmentHintLayout;
}

export type MapContext = {
  mapId: string;
  templates: TileTemplates | null;
  networkVisible: boolean;
  polesVisible: boolean;
  /** null = every GIS layer. Empty array draws no points. */
  layerIds: string[] | null;
  viewport: Viewport | null;
  bounds: Bounds | null;
};

export type MapController = {
  applyContext: (context: MapContext) => Promise<void>;
  setLineTiles: (visible: { network: boolean; poles: boolean }) => void;
  setLayerFilter: (layerIds: string[] | null) => void;
  setEquipmentVisible: (visible: boolean) => Promise<void>;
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
  const eqLinesOm = new window.ymaps.ObjectManager({
    clusterize: false,
    syncOverlayInit: false,
  });
  const eqPointsOm = new window.ymaps.ObjectManager({
    clusterize: false,
    syncOverlayInit: false,
  });
  map.geoObjects.add(pointsOm);
  map.geoObjects.add(fiberOm);

  let networkLayer: any = null;
  let polesLayer: any = null;
  let currentMapId: string | null = null;
  let tileTemplates: TileTemplates | null = null;
  let networkVisible = true;
  let polesVisible = false;
  let layerIds: string[] | null = null;
  let suppressRefresh = false;
  let equipmentOn = false;
  let equipmentAbort: AbortController | null = null;
  let equipmentGen = 0;
  let equipmentFeatures: MapFeature[] | null = null;
  let equipmentZoom: number | null = null;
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
    if (!currentMapId) return;
    try {
      saveViewport(currentMapId, getViewport());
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
    if (equipmentOn) return;
    if (config.line_render === "vector") return;
    const templates = tileTemplates;
    if (!templates) return;
    const retina = window.devicePixelRatio >= 1.5;
    const layerOpts = {
      tileTransparent: true,
      projection: window.ymaps.projection.sphericalMercator,
    };
    if (networkVisible) {
      networkLayer = new window.ymaps.Layer(
        retina ? templates.network_2x : templates.network,
        layerOpts,
      );
      map.layers.add(networkLayer);
    }
    if (polesVisible) {
      polesLayer = new window.ymaps.Layer(
        retina ? templates.poles_2x : templates.poles,
        layerOpts,
      );
      map.layers.add(polesLayer);
    }
  };

  const moveTo = (viewport: Viewport | null, bounds: Bounds | null) => {
    suppressRefresh = true;
    if (viewport) {
      const [west, south, east, north] = viewport.bbox;
      map.setCenter(
        [(south + north) / 2, (west + east) / 2],
        viewport.zoom,
        { duration: 0 },
      );
    } else if (bounds) {
      map.setBounds(
        [
          [bounds.ymin, bounds.xmin],
          [bounds.ymax, bounds.xmax],
        ],
        { checkZoomRange: true, duration: 0 },
      );
    }
    window.setTimeout(() => {
      suppressRefresh = false;
    }, 400);
  };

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

  const collectionOnMap = (child: any) => map.geoObjects.indexOf(child) !== -1;

  const setBaseObjectsVisible = (visible: boolean) => {
    for (const om of [pointsOm, fiberOm]) {
      const present = collectionOnMap(om);
      if (visible && !present) map.geoObjects.add(om);
      if (!visible && present) map.geoObjects.remove(om);
    }
  };

  const equipmentPointOptions = (size: number, label: string, caption: string) => {
    const hint = Boolean(caption) && !label;
    const hintLayout = hint ? getEquipmentHintLayout() : null;
    return {
      iconLayout: getEquipmentLabelLayout(),
      iconOffset: [-size / 2, -size / 2],
      iconShape: {
        type: "Rectangle",
        coordinates: [
          [-size / 2, -size / 2],
          [size / 2 + (label ? 148 : 0), size / 2],
        ],
      },
      cursor: "pointer",
      hasBalloon: false,
      openBalloonOnClick: false,
      hasHint: hint,
      openHintOnHover: hint,
      ...(hintLayout ? { hintLayout } : {}),
    };
  };

  const renderEquipmentLines = (features: MapFeature[]) => {
    const seen = new Map<string, number>();
    const objects: any[] = [];
    for (const feature of features) {
      if (feature.geometry.type !== "LineString") continue;
      const style = feature.properties.style ?? {};
      const color = cssColor(style.lineColor, "");
      if (!color) continue;
      const raw = feature.geometry.coordinates as number[][];
      if (!Array.isArray(raw) || raw.length < 2) continue;
      const coordinates: number[][] = [];
      let valid = true;
      for (const pair of raw) {
        const lon = Number(pair?.[0]);
        const lat = Number(pair?.[1]);
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
          valid = false;
          break;
        }
        coordinates.push([lat, lon]);
      }
      if (!valid || coordinates.length < 2) continue;
      const width = Math.max(1, finiteNumber(style.lineWidth, 3));
      const opacity = Math.min(1, Math.max(0, finiteNumber(style.lineOpacity, 0.9)));
      objects.push({
        type: "Feature",
        id: uniqueObjectId(String(feature.id), seen),
        geometry: { type: "LineString", coordinates },
        properties: {},
        options: {
          strokeColor: color,
          strokeWidth: width,
          strokeOpacity: opacity,
          hasBalloon: false,
          hasHint: false,
          cursor: "default",
        },
      });
    }
    eqLinesOm.removeAll();
    if (objects.length) eqLinesOm.add(objects);
  };

  const renderEquipmentPoints = (features: MapFeature[], zoom: number) => {
    const seen = new Map<string, number>();
    const objects: any[] = [];
    for (const feature of features) {
      if (feature.geometry.type !== "Point") continue;
      const coords = feature.geometry.coordinates as number[];
      const lon = Number(coords?.[0]);
      const lat = Number(coords?.[1]);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      const style = feature.properties.style ?? {};
      const caption =
        feature.properties.showLabel === false
          ? ""
          : equipmentCaption(feature.properties.title);
      const label = equipmentLabelText(
        caption,
        zoom,
        config.equipment_label_min_zoom,
      );
      const size = pointPixelSize(zoom, config, style, false);
      const clickId =
        feature.properties.clickId || feature.properties.id || feature.id;
      objects.push({
        type: "Feature",
        id: uniqueObjectId(String(feature.id), seen),
        geometry: { type: "Point", coordinates: [lat, lon] },
        properties: {
          clickId: String(clickId),
          hintContent: label ? "" : caption,
          mmLabel: label,
          mmDot: cssColor(style.iconColor, "#5c5c5c"),
          mmSize: size,
        },
        options: equipmentPointOptions(size, label, caption),
      });
    }
    eqPointsOm.removeAll();
    if (!objects.length) return;
    eqPointsOm.add(objects);
    for (const obj of objects) {
      eqPointsOm.objects.setObjectOptions(obj.id, obj.options);
    }
  };

  const clearEquipment = () => {
    equipmentFeatures = null;
    equipmentZoom = null;
    eqLinesOm.removeAll();
    eqPointsOm.removeAll();
    if (collectionOnMap(eqLinesOm)) map.geoObjects.remove(eqLinesOm);
    if (collectionOnMap(eqPointsOm)) map.geoObjects.remove(eqPointsOm);
  };

  const syncEquipmentZoom = () => {
    if (!equipmentOn || !equipmentFeatures) return;
    const zoom = getViewport().zoom;
    if (zoom === equipmentZoom) return;
    equipmentZoom = zoom;
    renderEquipmentPoints(equipmentFeatures, zoom);
  };

  const refreshFeatures = async () => {
    if (equipmentOn || !currentMapId) return;
    const vp = getViewport();
    persistView();
    if (layerIds && layerIds.length === 0) {
      abort?.abort();
      generation += 1;
      pointsOm.removeAll();
      onThinned(false);
      onStatus("");
      return;
    }
    const interactive = pointsInteractiveAtZoom(config, vp.zoom);
    const bbox = vp.bbox.join(",");
    abort?.abort();
    abort = new AbortController();
    const gen = ++generation;
    onStatus("Загрузка точек…");
    try {
      const data = await api.getFeatures(
        currentMapId,
        bbox,
        vp.zoom,
        layerIds,
        abort.signal,
      );
      if (gen !== generation || equipmentOn) return;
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
      if (gen !== generation || equipmentOn) return;

      for (const obj of objects) {
        if (!obj.properties.iconId) continue;
        const href = hrefByKey.get(
          `${obj.properties.iconId}:${obj.properties.size}`,
        );
        if (href) obj.options.iconImageHref = href;
      }

      pointsOm.removeAll();
      if (equipmentOn) return;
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

  eqPointsOm.objects.events.add("click", (e: any) => {
    const objectId = e.get("objectId");
    const obj = eqPointsOm.objects.getById(objectId);
    const clickId = obj?.properties?.clickId;
    if (!clickId) return;
    onPointClick(String(clickId));
  });

  map.events.add("actionend", () => {
    if (debounceTimer) window.clearTimeout(debounceTimer);
    debounceTimer = null;
    if (suppressRefresh) {
      persistView();
      return;
    }
    if (equipmentOn) {
      persistView();
      syncEquipmentZoom();
      return;
    }
    debounceTimer = window.setTimeout(() => {
      void refreshFeatures();
    }, 280);
  });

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
    if (equipmentOn || bounds.length < 2) return;
    try {
      map.setBounds(window.ymaps.util.bounds.fromPoints(bounds), {
        checkZoomRange: true,
        zoomMargin: 48,
      });
    } catch {
      /* ignore */
    }
  };

  const setEquipmentVisible = async (visible: boolean) => {
      const gen = ++equipmentGen;
      equipmentAbort?.abort();
      equipmentAbort = null;
      equipmentOn = visible;
      if (!visible) {
        clearEquipment();
        applyRasterLayers();
        setBaseObjectsVisible(true);
        void refreshFeatures();
        return;
      }
      abort?.abort();
      if (debounceTimer) {
        window.clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      setBaseObjectsVisible(false);
      applyRasterLayers();
      onThinned(false);
      clearEquipment();
      if (!collectionOnMap(eqLinesOm)) map.geoObjects.add(eqLinesOm);
      if (!collectionOnMap(eqPointsOm)) map.geoObjects.add(eqPointsOm);
      onStatus("Загрузка оборудования…");
      const controller = new AbortController();
      equipmentAbort = controller;
      try {
        const mapId = currentMapId;
        if (!mapId) {
          onStatus("Карта не выбрана");
          return;
        }
        const data = await api.getActiveEquipment(mapId, controller.signal);
        if (gen !== equipmentGen || !equipmentOn) return;
        if (data.meta?.ready === false) {
          onStatus("Слой оборудования ещё не посчитан. Запустите синхронизацию.");
          return;
        }
        equipmentFeatures = data.features ?? [];
        equipmentZoom = getViewport().zoom;
        renderEquipmentLines(equipmentFeatures);
        renderEquipmentPoints(equipmentFeatures, equipmentZoom);
        onStatus(equipmentFeatures.length ? "" : "Нет кабелей между устройствами");
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        if (gen !== equipmentGen || !equipmentOn) return;
        onStatus(err instanceof Error ? err.message : "Ошибка загрузки оборудования");
      }
  };

  return {
    async applyContext(context: MapContext) {
      currentMapId = context.mapId;
      tileTemplates = context.templates;
      networkVisible = context.networkVisible;
      polesVisible = context.polesVisible;
      layerIds = context.layerIds;
      applyRasterLayers();
      moveTo(context.viewport, context.bounds);
      if (equipmentOn) {
        await setEquipmentVisible(true);
        return;
      }
      await refreshFeatures();
    },
    setLineTiles(visible: { network: boolean; poles: boolean }) {
      networkVisible = visible.network;
      polesVisible = visible.poles;
      if (!equipmentOn) applyRasterLayers();
    },
    setLayerFilter(next: string[] | null) {
      layerIds = next;
      if (!equipmentOn) void refreshFeatures();
    },
    setEquipmentVisible,
    setFiberPath,
    clearFiberPath(restore) {
      fiberOm.removeAll();
      const target = restore ?? savedBeforeTrace;
      savedBeforeTrace = null;
      if (target && !equipmentOn) {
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
      equipmentAbort?.abort();
      if (debounceTimer) window.clearTimeout(debounceTimer);
      map.destroy();
    },
  };
}
