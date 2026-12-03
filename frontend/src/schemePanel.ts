import {
  buildSchemeSvgContent,
  escape,
  fiberFromReach,
  type FiberTrace,
  type OpticalScheme,
} from "@optical-scheme";

import { api, ApiError } from "./api";

export type SchemePanelHost = {
  side: HTMLElement;
  schemeEl: HTMLElement;
  traceEl: HTMLElement;
};

export type SchemeHandlers = {
  onTraceShapes: (trace: FiberTrace) => void;
  onClearTrace: () => void;
};

function bindSchemeInteractions(
  host: HTMLElement,
  scheme: OpticalScheme,
  selectedFiberId: string | null,
  selectedEndKey: string | null,
  onFiber: (fiberId: string, side: number) => void,
  onEnd: (key: string) => void,
): void {
  const { W, H, markup } = buildSchemeSvgContent(scheme, {
    selectedFiberId,
    selectedEndKey,
  });
  host.innerHTML = `
    <div class="nmm-scheme-toolbar">
      <strong>${escape(scheme.node.title || "Схема коммутации")}</strong>
      <span class="nmm-scheme-zoom">
        <button type="button" data-zoom="in" aria-label="Приблизить">+</button>
        <button type="button" data-zoom="out" aria-label="Отдалить">−</button>
        <button type="button" data-zoom="reset" aria-label="Сбросить">1:1</button>
        <button type="button" data-close>Закрыть</button>
      </span>
    </div>
    <div class="nmm-scheme-scroll">
      <svg viewBox="0 0 ${W} ${H}" width="100%" height="100%" role="img" aria-label="Схема коммутации">${markup}</svg>
    </div>
  `;

  const svg = host.querySelector<SVGSVGElement>("svg");
  const viewport = { x: 0, y: 0, w: W, h: H };
  const applyView = () => {
    svg?.setAttribute(
      "viewBox",
      `${viewport.x} ${viewport.y} ${viewport.w} ${viewport.h}`,
    );
  };
  applyView();

  const zoomAt = (factor: number, cx: number, cy: number) => {
    const nextW = Math.min(W * 4, Math.max(W / 8, viewport.w * factor));
    const nextH = (nextW / viewport.w) * viewport.h;
    const kx = nextW / viewport.w;
    const ky = nextH / viewport.h;
    viewport.x = cx - (cx - viewport.x) * kx;
    viewport.y = cy - (cy - viewport.y) * ky;
    viewport.w = nextW;
    viewport.h = nextH;
    applyView();
  };

  host.querySelector('[data-zoom="in"]')?.addEventListener("click", () => {
    zoomAt(1 / 1.25, viewport.x + viewport.w / 2, viewport.y + viewport.h / 2);
  });
  host.querySelector('[data-zoom="out"]')?.addEventListener("click", () => {
    zoomAt(1.25, viewport.x + viewport.w / 2, viewport.y + viewport.h / 2);
  });
  host.querySelector('[data-zoom="reset"]')?.addEventListener("click", () => {
    viewport.x = 0;
    viewport.y = 0;
    viewport.w = W;
    viewport.h = H;
    applyView();
  });

  if (!svg) return;
  let pan: { sx: number; sy: number; vx: number; vy: number } | null = null;
  let moved = false;

  svg.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const rect = svg.getBoundingClientRect();
      const sx = viewport.w / Math.max(rect.width, 1);
      const sy = viewport.h / Math.max(rect.height, 1);
      const cx = viewport.x + (e.clientX - rect.left) * sx;
      const cy = viewport.y + (e.clientY - rect.top) * sy;
      zoomAt(e.deltaY > 0 ? 1.15 : 1 / 1.15, cx, cy);
    },
    { passive: false },
  );

  svg.addEventListener("pointerdown", (e) => {
    const t = e.target as Element;
    if (t.closest("[data-fiber], [data-end], .optical-link")) return;
    svg.setPointerCapture(e.pointerId);
    pan = { sx: e.clientX, sy: e.clientY, vx: viewport.x, vy: viewport.y };
    moved = false;
  });
  svg.addEventListener("pointermove", (e) => {
    if (!pan) return;
    const rect = svg.getBoundingClientRect();
    const scaleX = viewport.w / Math.max(rect.width, 1);
    const scaleY = viewport.h / Math.max(rect.height, 1);
    const dx = (e.clientX - pan.sx) * scaleX;
    const dy = (e.clientY - pan.sy) * scaleY;
    if (Math.hypot(dx, dy) > 2) moved = true;
    viewport.x = pan.vx - dx;
    viewport.y = pan.vy - dy;
    applyView();
  });
  const endPan = () => {
    pan = null;
  };
  svg.addEventListener("pointerup", endPan);
  svg.addEventListener("pointercancel", endPan);

  host.querySelectorAll<SVGGElement>("[data-fiber]").forEach((el) => {
    el.style.cursor = "pointer";
    el.addEventListener("click", (e) => {
      if (moved) return;
      e.stopPropagation();
      const fiberId = el.dataset.fiber;
      const side = Number(el.dataset.side);
      if (fiberId && (side === 1 || side === 2)) onFiber(fiberId, side);
    });
  });

  host.querySelectorAll<SVGGElement>("g[data-end]").forEach((el) => {
    el.style.cursor = "pointer";
    el.addEventListener("click", (e) => {
      if (moved) return;
      e.stopPropagation();
      const key = el.dataset.end;
      if (key) onEnd(key);
    });
  });

  host.querySelectorAll<SVGPathElement>("path.optical-link").forEach((el) => {
    el.style.cursor = "pointer";
    el.addEventListener("click", (e) => {
      if (moved) return;
      e.stopPropagation();
      const a = el.dataset.linkA || "";
      const b = el.dataset.linkB || "";
      const key = a.startsWith("fiber:") ? b || a : a || b;
      if (key) onEnd(key);
    });
  });
}

export function createSchemePanel(
  host: SchemePanelHost,
  handlers: SchemeHandlers,
): {
  open: (featureId: string) => Promise<void>;
  close: () => void;
} {
  let scheme: OpticalScheme | null = null;
  let selectedFiberId: string | null = null;
  let selectedEndKey: string | null = null;
  let traceAbort: AbortController | null = null;

  const setTraceStatus = (content: {
    title: string;
    detail: string;
    hops?: number;
    loading?: boolean;
    error?: string;
  } | null) => {
    if (!content) {
      host.traceEl.classList.add("hidden");
      host.traceEl.innerHTML = "";
      return;
    }
    host.traceEl.classList.remove("hidden");
    const hopsText = content.loading
      ? "Строим путь…"
      : content.error
        ? escape(content.error)
        : content.hops != null
          ? `${content.hops} участок(ов)`
          : "";
    host.traceEl.innerHTML = `
      <div class="nmm-trace-text">
        <strong>${escape(content.title)}</strong>
        <span>${escape(content.detail)}${hopsText ? ` · ${hopsText}` : ""}</span>
      </div>
      <button type="button" class="btn btn-sm btn-secondary" data-clear-trace>Сбросить трассу</button>
    `;
    host.traceEl
      .querySelector("[data-clear-trace]")
      ?.addEventListener("click", () => {
        selectedFiberId = null;
        selectedEndKey = null;
        handlers.onClearTrace();
        setTraceStatus(null);
        if (scheme) redraw();
      });
  };

  const runTrace = async (fiberId: string, side: number, lambda?: number | null) => {
    selectedFiberId = fiberId;
    selectedEndKey = `fiber:${fiberId}:${side}`;
    redraw();
    traceAbort?.abort();
    traceAbort = new AbortController();
    setTraceStatus({
      title: `Волокно ${fiberId}`,
      detail: `сторона ${side}`,
      loading: true,
    });
    try {
      const trace = (await api.traceFiber(
        fiberId,
        side,
        lambda,
        traceAbort.signal,
      )) as FiberTrace;
      const ends = Object.values(trace.nodes || {})
        .map((n) => n.title || n.id)
        .filter(Boolean);
      setTraceStatus({
        title: ends.length ? ends.join(" → ") : `Волокно ${fiberId}`,
        detail: `сторона ${side}`,
        hops: trace.hops?.length ?? 0,
      });
      handlers.onTraceShapes(trace);
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      const message =
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : "ошибка трассы";
      setTraceStatus({
        title: "Трассировка",
        detail: "",
        error: message,
      });
    }
  };

  const onFiber = (fiberId: string, side: number) => {
    void runTrace(fiberId, side, null);
  };

  const onEnd = (key: string) => {
    if (!scheme) return;
    selectedEndKey = key;
    const hit = fiberFromReach(scheme, [key]);
    if (!hit) {
      redraw();
      setTraceStatus({
        title: "Порт",
        detail: key,
        error: "Нет связанного волокна",
      });
      return;
    }
    void runTrace(hit.fiberId, hit.side, hit.lambda);
  };

  const redraw = () => {
    if (!scheme) return;
    bindSchemeInteractions(
      host.schemeEl,
      scheme,
      selectedFiberId,
      selectedEndKey,
      onFiber,
      onEnd,
    );
    host.schemeEl.querySelector("[data-close]")?.addEventListener("click", () => {
      close();
    });
  };

  const close = () => {
    scheme = null;
    selectedFiberId = null;
    selectedEndKey = null;
    traceAbort?.abort();
    host.schemeEl.classList.add("hidden");
    host.schemeEl.innerHTML = "";
    setTraceStatus(null);
    handlers.onClearTrace();
    const card = host.side.querySelector("#nmm-card");
    if (!card || card.classList.contains("hidden")) {
      host.side.classList.add("hidden");
    }
  };

  return {
    async open(featureId: string) {
      host.side.classList.remove("hidden");
      host.schemeEl.classList.remove("hidden");
      host.schemeEl.innerHTML = `<p class="nmm-loading">Загрузка схемы…</p>`;
      try {
        scheme = (await api.getOptical(featureId)) as OpticalScheme;
        selectedFiberId = null;
        selectedEndKey = null;
        setTraceStatus(null);
        handlers.onClearTrace();
        redraw();
      } catch (err) {
        const message =
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : "не удалось загрузить схему";
        host.schemeEl.innerHTML = `<p class="nmm-error">${escape(message)}</p>
          <button type="button" class="btn btn-sm btn-secondary" data-close>Закрыть</button>`;
        host.schemeEl.querySelector("[data-close]")?.addEventListener("click", close);
      }
    },
    close,
  };
}
