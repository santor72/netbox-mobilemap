export type Viewport = {
  bbox: [number, number, number, number];
  zoom: number;
};

const MAP_KEY = "netbox_mobilemap.selectedMapId";
const LAYERS_PREFIX = "netbox_mobilemap.layers.";
const VIEWPORT_PREFIX = "netbox_mobilemap.viewport.";
const LINE_TILES_PREFIX = "netbox_mobilemap.lineTiles.";
/** Viewport saved before maps were selectable. Used once for the configured map. */
const LEGACY_VIEWPORT = "netbox_mobilemap.viewport";

export type StoredLineTiles = {
  network: boolean;
  poles: boolean;
};

export function loadMapId(): string | null {
  return localStorage.getItem(MAP_KEY);
}

export function saveMapId(mapId: string): void {
  localStorage.setItem(MAP_KEY, mapId);
}

export function loadLayerIds(mapId: string): string[] | null {
  const raw = localStorage.getItem(LAYERS_PREFIX + mapId);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((id): id is string => typeof id === "string");
  } catch {
    return null;
  }
}

export function saveLayerIds(mapId: string, layerIds: string[]): void {
  localStorage.setItem(LAYERS_PREFIX + mapId, JSON.stringify(layerIds));
}

export function loadLineTiles(mapId: string): StoredLineTiles {
  const raw = localStorage.getItem(LINE_TILES_PREFIX + mapId);
  if (!raw) return { network: true, poles: false };
  try {
    const parsed = JSON.parse(raw) as Partial<StoredLineTiles>;
    return {
      network: parsed.network !== false,
      poles: parsed.poles === true,
    };
  } catch {
    return { network: true, poles: false };
  }
}

export function saveLineTiles(mapId: string, value: StoredLineTiles): void {
  localStorage.setItem(LINE_TILES_PREFIX + mapId, JSON.stringify(value));
}

function parseViewport(raw: string): Viewport | null {
  try {
    const parsed = JSON.parse(raw) as Viewport;
    if (
      !Array.isArray(parsed.bbox) ||
      parsed.bbox.length !== 4 ||
      typeof parsed.zoom !== "number" ||
      !Number.isFinite(parsed.zoom)
    ) {
      return null;
    }
    const [west, south, east, north] = parsed.bbox;
    if (!(west < east && south < north)) return null;
    return { bbox: [west, south, east, north], zoom: parsed.zoom };
  } catch {
    return null;
  }
}

export function loadViewport(mapId: string, legacyMapId: string): Viewport | null {
  const scoped = localStorage.getItem(VIEWPORT_PREFIX + mapId);
  if (scoped) return parseViewport(scoped);
  if (legacyMapId && mapId === legacyMapId) {
    const legacy = localStorage.getItem(LEGACY_VIEWPORT);
    if (legacy) return parseViewport(legacy);
  }
  return null;
}

export function saveViewport(mapId: string, viewport: Viewport): void {
  localStorage.setItem(VIEWPORT_PREFIX + mapId, JSON.stringify(viewport));
}
