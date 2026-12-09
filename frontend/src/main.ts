import "./styles.css";

import {
  api,
  ApiError,
  readPageConfig,
  type AppConfig,
  type Bounds,
  type FeatureDetail,
  type LayerRow,
  type MapRow,
  type TileTemplates,
} from "./api";
import { createMap, type MapController } from "./map";
import { createSchemePanel } from "./schemePanel";
import {
  loadLayerIds,
  loadLineTiles,
  loadMapId,
  loadViewport,
  saveLayerIds,
  saveLineTiles,
  saveMapId,
  type StoredLineTiles,
} from "./storage";
import { escape } from "@optical-scheme";
import type { FiberTrace } from "@optical-scheme";

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el;
}

function $optional(id: string): HTMLElement | null {
  return document.getElementById(id);
}

function showCard(
  cardEl: HTMLElement,
  sideEl: HTMLElement,
  detail: FeatureDetail,
  onScheme: (() => void) | null,
  onClose: () => void,
): void {
  sideEl.classList.remove("hidden");
  cardEl.classList.remove("hidden");
  const title = escape(detail.title || detail.id);
  const layer = escape(detail.layer_name || "—");
  const desc = escape(detail.description || "");
  const devices = (detail.devices ?? []).filter(
    (name): name is string => typeof name === "string" && name.trim() !== "",
  );
  const deviceList = devices.length
    ? `<dt>Устройства</dt><dd><ul class="nmm-card-devices">${devices
        .map((name) => `<li>${escape(name.trim())}</li>`)
        .join("")}</ul></dd>`
    : "";
  cardEl.innerHTML = `
    <div class="nmm-card-head">
      <strong>${title}</strong>
      <button type="button" class="btn btn-sm btn-ghost" data-close-card aria-label="Закрыть">×</button>
    </div>
    <dl class="nmm-card-meta">
      <dt>Слой</dt><dd>${layer}</dd>
      ${deviceList}
      ${desc ? `<dt>Описание</dt><dd>${desc}</dd>` : ""}
    </dl>
    ${
      detail.optical && onScheme
        ? `<button type="button" class="btn btn-sm btn-primary" data-open-scheme>Схема коммутации</button>`
        : ""
    }
  `;
  cardEl.querySelector("[data-close-card]")?.addEventListener("click", onClose);
  cardEl.querySelector("[data-open-scheme]")?.addEventListener("click", () => {
    onScheme?.();
  });
}

function polesLayerNames(config: AppConfig): Set<string> {
  const names = config.line_tile_poles_layer_names ?? [];
  return new Set(names.map((name) => name.trim()).filter(Boolean));
}

function defaultSelectedLayerIds(config: AppConfig, rows: LayerRow[]): Set<string> {
  const off = polesLayerNames(config);
  return new Set(rows.filter((row) => !off.has(row.name)).map((row) => row.id));
}

async function boot(): Promise<void> {
  const page = readPageConfig();
  const statusEl = $("nmm-status");
  const thinnedEl = $("nmm-thinned");
  const toolbar = $("nmm-root").querySelector(".nmm-toolbar") as HTMLElement | null;
  const equipmentLayerEl = $("nmm-equipment-layer");
  const lineTilesEl = $("nmm-line-tiles");
  const layersListEl = $("nmm-layers-list");
  const side = $("nmm-side");
  const cardEl = $("nmm-card");
  const schemeEl = $("nmm-scheme");
  const traceEl = $("nmm-trace");

  const ensureMapSelect = (): {
    wrap: HTMLElement;
    select: HTMLSelectElement;
  } => {
    let wrap = $optional("nmm-map-select-wrap");
    let select = $optional("nmm-map-select") as HTMLSelectElement | null;
    if (!wrap || !select) {
      wrap = document.createElement("div");
      wrap.id = "nmm-map-select-wrap";
      wrap.className = "nmm-control";
      const label = document.createElement("label");
      label.htmlFor = "nmm-map-select";
      label.textContent = "Карта";
      select = document.createElement("select");
      select.id = "nmm-map-select";
      // no-ts: NetBox Tom Select otherwise replaces the control and drops async options.
      select.className = "form-select form-select-sm no-ts";
      wrap.append(label, select);
      const anchor = $optional("nmm-layers-panel");
      if (toolbar && anchor) toolbar.insertBefore(wrap, anchor);
      else if (toolbar) toolbar.prepend(wrap);
      else document.body.prepend(wrap);
    }
    return { wrap, select };
  };

  if (page.bootstrap_error) {
    statusEl.textContent = page.bootstrap_error;
  }
  if (!page.yandex_maps_api_key) {
    statusEl.textContent =
      "Задайте yandex_maps_api_key в PLUGINS_CONFIG['netbox_mobilemap'].";
    return;
  }

  let config: AppConfig;
  try {
    config = await api.getConfig();
  } catch (err) {
    statusEl.textContent =
      err instanceof ApiError
        ? err.message
        : err instanceof Error
          ? err.message
          : "Не удалось получить /proxy/config/";
    return;
  }

  let maps: MapRow[] = [];
  let mapsError: string | null = null;
  try {
    const payload = await api.listMaps();
    const rows = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.rows)
        ? payload.rows
        : [];
    maps = rows.filter(
      (row): row is MapRow =>
        !!row && typeof row.id === "string" && row.id.length > 0,
    );
  } catch (err) {
    mapsError =
      err instanceof ApiError
        ? err.message
        : err instanceof Error
          ? err.message
          : "Не удалось получить список карт";
  }
  if (!maps.length && page.map_id) {
    // Settings map_id remains usable when /maps is down or empty.
    maps = [{ id: page.map_id, name: page.map_id }];
  }
  if (!maps.length) {
    statusEl.textContent = mapsError || "Нет доступных карт";
    return;
  }
  if (mapsError) {
    statusEl.textContent = mapsError;
  }

  const savedMapId = loadMapId();
  // Configured map_id wins over a stale localStorage pick when present in the list.
  const preferred =
    page.map_id && maps.some((row) => row.id === page.map_id)
      ? page.map_id
      : maps[0].id;
  const initial =
    page.map_id && maps.some((row) => row.id === page.map_id)
      ? page.map_id
      : savedMapId && maps.some((row) => row.id === savedMapId)
        ? savedMapId
        : preferred;

  const { wrap: mapSelectWrap, select: mapSelect } = ensureMapSelect();
  mapSelect.classList.add("no-ts");
  // Drop a NetBox Tom Select shell left from an empty select before options arrived.
  const tom = (mapSelect as HTMLSelectElement & { tomselect?: { destroy: () => void } })
    .tomselect;
  if (tom) {
    try {
      tom.destroy();
    } catch {
      /* ignore */
    }
  }
  mapSelect.innerHTML = "";
  for (const row of maps) {
    const option = document.createElement("option");
    option.value = row.id;
    option.textContent = row.name || row.id;
    if (row.id === initial) option.selected = true;
    mapSelect.append(option);
  }
  // Always show the control: one map still needs a visible label; many maps need a switcher.
  mapSelectWrap.classList.remove("hidden");
  mapSelect.disabled = maps.length <= 1;

  let map: MapController | null = null;
  let activeFeatureId: string | null = null;
  let currentMapId: string | null = null;
  let layers: LayerRow[] = [];
  let selectedLayerIds = new Set<string>();
  let lineTilePrefs: StoredLineTiles = { network: true, poles: false };
  let lineTileVersionReady = false;
  let equipmentLayer = false;
  let selectGeneration = 0;

  const schemePanel = createSchemePanel(
    { side, schemeEl, traceEl },
    {
      onTraceShapes(trace: FiberTrace) {
        map?.setFiberPath(trace.shapes ?? []);
      },
      onClearTrace() {
        map?.clearFiberPath();
      },
    },
  );

  const closeCard = () => {
    cardEl.classList.add("hidden");
    cardEl.innerHTML = "";
    activeFeatureId = null;
    if (schemeEl.classList.contains("hidden")) {
      side.classList.add("hidden");
    }
  };

  const closeInspectors = () => {
    closeCard();
    schemePanel.close();
  };

  const layerParam = (): string[] | null =>
    selectedLayerIds.size === layers.length ? null : [...selectedLayerIds];

  const lockGisLayers = (locked: boolean) => {
    for (const input of layersListEl.querySelectorAll<HTMLInputElement>("input")) {
      input.disabled = locked;
    }
    for (const input of lineTilesEl.querySelectorAll<HTMLInputElement>("input")) {
      input.disabled = locked;
    }
  };

  const renderLayers = () => {
    layersListEl.innerHTML = "";
    for (const layer of layers) {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.value = layer.id;
      input.checked = selectedLayerIds.has(layer.id);
      input.addEventListener("change", () => {
        if (input.checked) selectedLayerIds.add(layer.id);
        else selectedLayerIds.delete(layer.id);
        if (currentMapId) saveLayerIds(currentMapId, [...selectedLayerIds]);
        map?.setLayerFilter(layerParam());
      });
      label.append(input, document.createTextNode(` ${layer.name}`));
      layersListEl.append(label);
    }
    lockGisLayers(equipmentLayer);
  };

  const renderLineTiles = () => {
    lineTilesEl.innerHTML = "";
    if (config.line_render === "vector") {
      lineTilesEl.classList.add("hidden");
      return;
    }
    lineTilesEl.classList.remove("hidden");
    const items: { key: keyof StoredLineTiles; label: string }[] = [
      { key: "network", label: "Сеть (линии)" },
      { key: "poles", label: "Линии столбов" },
    ];
    for (const item of items) {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = lineTilePrefs[item.key];
      input.addEventListener("change", () => {
        lineTilePrefs = { ...lineTilePrefs, [item.key]: input.checked };
        if (currentMapId) saveLineTiles(currentMapId, lineTilePrefs);
        map?.setLineTiles(lineTilePrefs);
      });
      label.append(input, document.createTextNode(` ${item.label}`));
      lineTilesEl.append(label);
    }
    if (!lineTileVersionReady) {
      const hint = document.createElement("p");
      hint.className = "nmm-line-tiles-hint";
      hint.textContent = "Тайлы ещё не сгенерированы (--tiles-only)";
      lineTilesEl.append(hint);
    }
    lockGisLayers(equipmentLayer);
  };

  const renderEquipmentToggle = () => {
    equipmentLayerEl.innerHTML = "";
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = equipmentLayer;
    input.addEventListener("change", () => {
      equipmentLayer = input.checked;
      lockGisLayers(equipmentLayer);
      if (equipmentLayer) {
        closeInspectors();
        thinnedEl.classList.add("hidden");
      }
      void map?.setEquipmentVisible(equipmentLayer);
    });
    label.append(input, document.createTextNode(" Оборудование"));
    equipmentLayerEl.append(label);
  };

  const selectMap = async (mapId: string) => {
    const generation = ++selectGeneration;
    currentMapId = mapId;
    saveMapId(mapId);
    closeInspectors();

    const { rows } = await api.listLayers(mapId);
    if (generation !== selectGeneration) return;
    layers = rows ?? [];
    const saved = loadLayerIds(mapId);
    if (saved) {
      const known = new Set(layers.map((row) => row.id));
      const picked = saved.filter((id) => known.has(id));
      selectedLayerIds =
        picked.length === 0 && saved.length > 0
          ? defaultSelectedLayerIds(config, layers)
          : new Set(picked);
    } else {
      selectedLayerIds = defaultSelectedLayerIds(config, layers);
    }
    lineTilePrefs = loadLineTiles(mapId);
    renderLayers();

    let templates: TileTemplates | null = null;
    lineTileVersionReady = false;
    if (config.line_render !== "vector") {
      try {
        const tiles = await api.getTiles(mapId);
        if (generation !== selectGeneration) return;
        templates = tiles.tile_templates;
        lineTileVersionReady = Boolean(templates);
      } catch {
        if (generation !== selectGeneration) return;
        templates = null;
        lineTileVersionReady = false;
      }
    }
    if (generation !== selectGeneration) return;
    renderLineTiles();

    let bounds: Bounds | null = null;
    const viewport = loadViewport(mapId, page.map_id);
    if (!viewport) {
      try {
        bounds = await api.getBounds(mapId);
        if (generation !== selectGeneration) return;
      } catch (err) {
        if (generation !== selectGeneration) return;
        if (err instanceof ApiError && err.code === "MAP_EMPTY") {
          statusEl.textContent = "Карта пуста";
        } else {
          statusEl.textContent =
            err instanceof Error ? err.message : "Не удалось получить границы карты";
        }
      }
    }

    if (generation !== selectGeneration) return;
    await map?.applyContext({
      mapId,
      templates,
      networkVisible: lineTilePrefs.network,
      polesVisible: lineTilePrefs.poles,
      layerIds: layerParam(),
      viewport,
      bounds,
    });
  };

  map = await createMap({
    container: $("nmm-map"),
    page,
    config,
    onThinned(thinned) {
      thinnedEl.classList.toggle("hidden", !thinned);
    },
    onStatus(text) {
      if (!page.bootstrap_error) statusEl.textContent = text;
    },
    async onPointClick(featureId) {
      activeFeatureId = featureId;
      try {
        const detail = await api.getFeature(featureId);
        if (activeFeatureId !== featureId) return;
        showCard(
          cardEl,
          side,
          detail,
          detail.optical
            ? () => {
                void schemePanel.open(featureId);
              }
            : null,
          closeCard,
        );
      } catch (err) {
        statusEl.textContent =
          err instanceof Error ? err.message : "Ошибка карточки";
      }
    },
  });

  renderEquipmentToggle();
  mapSelect.addEventListener("change", () => {
    void selectMap(mapSelect.value).catch((err) => {
      statusEl.textContent =
        err instanceof Error ? err.message : "Не удалось открыть карту";
    });
  });

  try {
    await selectMap(initial);
  } catch (err) {
    statusEl.textContent =
      err instanceof Error ? err.message : "Не удалось открыть карту";
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => {
    void boot();
  });
} else {
  void boot();
}
