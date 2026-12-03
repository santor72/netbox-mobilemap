import "./styles.css";

import { api, ApiError, readPageConfig, type FeatureDetail } from "./api";
import { createMap, type MapController } from "./map";
import { createSchemePanel } from "./schemePanel";
import { escape } from "@optical-scheme";
import type { FiberTrace } from "@optical-scheme";

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el;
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

async function boot(): Promise<void> {
  const page = readPageConfig();
  const statusEl = $("nmm-status");
  const thinnedEl = $("nmm-thinned");
  const polesToggle = document.getElementById(
    "nmm-poles-toggle",
  ) as HTMLInputElement | null;
  const equipmentToggle = document.getElementById(
    "nmm-equipment-toggle",
  ) as HTMLInputElement | null;
  const side = $("nmm-side");
  const cardEl = $("nmm-card");
  const schemeEl = $("nmm-scheme");
  const traceEl = $("nmm-trace");

  if (page.bootstrap_error) {
    statusEl.textContent = page.bootstrap_error;
  }
  if (!page.yandex_maps_api_key) {
    statusEl.textContent =
      "Задайте yandex_maps_api_key в PLUGINS_CONFIG['netbox_mobilemap'].";
    return;
  }

  let config;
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

  let map: MapController | null = null;
  let activeFeatureId: string | null = null;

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

  polesToggle?.addEventListener("change", () => {
    map?.setPolesVisible(Boolean(polesToggle.checked));
  });

  equipmentToggle?.addEventListener("change", () => {
    const on = Boolean(equipmentToggle.checked);
    if (polesToggle) polesToggle.disabled = on;
    if (on) {
      closeCard();
      thinnedEl.classList.add("hidden");
    }
    void map?.setEquipmentVisible(on);
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => {
    void boot();
  });
} else {
  void boot();
}
