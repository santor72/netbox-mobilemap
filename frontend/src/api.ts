/** Browser client for the plugin proxy whitelist (no Basic — Django adds it). */

export type AppConfig = {
  map_provider?: string;
  point_detail_zoom: number;
  /** From /api/config. Titles are drawn from this zoom; hover below it. */
  equipment_label_min_zoom?: number;
  point_detail_zoom_second?: number | null;
  point_icon_size: number;
  point_circle_size: number;
  point_fixed_size_max_zoom: number;
  icon_fixed?: boolean;
  point_overview_icons?: string[];
  point_overview_icons_second?: string[];
  max_point_count?: number;
  line_render?: "vector" | "raster";
  /** GIS layer names drawn into the poles overlay and unchecked until enabled. */
  line_tile_poles_layer_names?: string[];
  tile_z_min?: number;
  tile_z_max?: number;
};

export type MapRow = {
  id: string;
  name: string;
};

export type LayerRow = {
  id: string;
  name: string;
  position: number;
  count: number;
  version: number;
};

export type TileTemplates = {
  network: string;
  network_2x: string;
  poles: string;
  poles_2x: string;
};

export type TilesPayload = {
  tile_templates: TileTemplates | null;
  tile_z_min: number | null;
  tile_z_max: number | null;
};

export type FeatureStyle = {
  iconId?: string | null;
  iconColor?: string;
  iconScale?: number;
  lineColor?: string;
  lineWidth?: number;
  lineOpacity?: number;
};

export type MapFeature = {
  type: "Feature";
  id: string;
  geometry: {
    type: "Point" | "LineString";
    coordinates: number[] | number[][];
  };
  properties: {
    id: string;
    layer_id?: string;
    kind?: string;
    title?: string;
    style?: FeatureStyle;
    /** Node id opened by a click. Equipment points use this instead of `id`. */
    clickId?: string;
    showLabel?: boolean;
  };
};

export type FeaturesResponse = {
  type: "FeatureCollection";
  features: MapFeature[];
  truncated: boolean;
  thinned: boolean;
  meta?: Record<string, unknown>;
};

export type FeatureDetail = {
  id: string;
  title?: string;
  description?: string;
  layer_name?: string;
  number?: number;
  kind?: string;
  optical?: boolean;
  /** Active equipment on this node. */
  devices?: string[];
};

export type Bounds = {
  xmin: number;
  ymin: number;
  xmax: number;
  ymax: number;
};

export type PageConfig = {
  /** Preferred map when the browser has no saved choice. May be empty. */
  map_id: string;
  yandex_maps_api_key: string;
  bootstrap_error: string | null;
};

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

const PROXY = "/plugins/mobilemap/proxy";

async function request<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    signal,
    headers: { Accept: "application/json" },
    credentials: "same-origin",
  });
  if (!response.ok) {
    let code = "HTTP_ERROR";
    let message = response.statusText;
    try {
      const body = await response.json();
      const detail = body.detail ?? body;
      if (typeof detail === "object" && detail) {
        code = detail.code ?? code;
        message = detail.error ?? detail.message ?? message;
      }
    } catch {
      /* ignore */
    }
    throw new ApiError(response.status, code, message);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export function readPageConfig(): PageConfig {
  const el = document.getElementById("nmm-page-config");
  if (!el?.textContent) {
    throw new Error("nmm-page-config missing");
  }
  return JSON.parse(el.textContent) as PageConfig;
}

export const api = {
  getConfig: (signal?: AbortSignal) =>
    request<AppConfig>(`${PROXY}/config/`, signal),
  listMaps: (signal?: AbortSignal) =>
    request<{ rows: MapRow[] } | MapRow[]>(`${PROXY}/maps/`, signal),
  listLayers: (mapId: string, signal?: AbortSignal) =>
    request<{ rows: LayerRow[] }>(
      `${PROXY}/layers/?map_id=${encodeURIComponent(mapId)}`,
      signal,
    ),
  getBounds: (mapId: string, signal?: AbortSignal) =>
    request<Bounds>(`${PROXY}/bounds/?map_id=${encodeURIComponent(mapId)}`, signal),
  getTiles: (mapId: string, signal?: AbortSignal) =>
    request<TilesPayload>(`${PROXY}/tiles/?map_id=${encodeURIComponent(mapId)}`, signal),
  getFeatures: (
    mapId: string,
    bbox: string,
    zoom: number,
    layers: string[] | null,
    signal?: AbortSignal,
  ) => {
    const params = new URLSearchParams({
      map_id: mapId,
      bbox,
      zoom: String(zoom),
    });
    if (layers && layers.length) params.set("layers", layers.join(","));
    return request<FeaturesResponse>(`${PROXY}/features/?${params}`, signal);
  },
  getActiveEquipment: (mapId: string, signal?: AbortSignal) =>
    request<FeaturesResponse>(
      `${PROXY}/optical/active/?map_id=${encodeURIComponent(mapId)}`,
      signal,
    ),
  getFeature: (featureId: string, signal?: AbortSignal) =>
    request<FeatureDetail>(`${PROXY}/features/${encodeURIComponent(featureId)}/`, signal),
  getOptical: (featureId: string, signal?: AbortSignal) =>
    request(`${PROXY}/features/${encodeURIComponent(featureId)}/optical/`, signal),
  traceFiber: (
    fiberId: string,
    side: number,
    lambdaNm?: number | null,
    signal?: AbortSignal,
  ) => {
    const params = new URLSearchParams({ side: String(side) });
    if (lambdaNm != null) params.set("lambda", String(lambdaNm));
    return request(
      `${PROXY}/optical/fibers/${encodeURIComponent(fiberId)}/trace/?${params}`,
      signal,
    );
  },
  assetUrl: (assetId: string) =>
    `${PROXY}/assets/${encodeURIComponent(assetId)}/`,
};

/** Same rule as mobilemap pointsInteractiveAtZoom. */
function pointOverviewAllowlist(config: AppConfig, zoom: number): string[] | null {
  const zDetail = config.point_detail_zoom;
  if (zoom >= zDetail) return null;

  const z2 = config.point_detail_zoom_second;
  const first = config.point_overview_icons ?? [];
  const second = config.point_overview_icons_second ?? [];
  const secondActive =
    second.length > 0 && z2 != null && Number.isFinite(z2) && z2 < zDetail;

  if (secondActive && zoom >= z2!) {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const name of [...first, ...second]) {
      if (!seen.has(name)) {
        seen.add(name);
        out.push(name);
      }
    }
    return out.length ? out : null;
  }
  return first.length > 0 ? first : null;
}

export function pointsInteractiveAtZoom(config: AppConfig, zoom: number): boolean {
  if (pointOverviewAllowlist(config, zoom) != null) return true;
  return zoom >= config.point_detail_zoom;
}

export function pointPixelSize(
  zoom: number,
  config: AppConfig,
  style: FeatureStyle,
  hasIcon: boolean,
): number {
  const forceFixed = Boolean(config.icon_fixed);
  const maxFixed = Number(config.point_fixed_size_max_zoom);
  const fixed =
    forceFixed ||
    !Number.isFinite(maxFixed) ||
    Number(zoom) <= maxFixed;
  let scale = 1;
  if (!fixed) {
    const raw = style.iconScale;
    const value = typeof raw === "number" ? raw : Number(raw);
    if (Number.isFinite(value) && value > 0) {
      scale = Math.min(3, Math.max(0.5, value));
    }
  }
  const base = hasIcon
    ? Number(config.point_icon_size) || 32
    : Number(config.point_circle_size) || 22;
  return Math.max(1, Math.round(base * scale));
}
