import { useEffect, useRef } from "react";
import type { FfEvent } from "@shared/events";
import { LINE, PAGE } from "@/components/person/satchel";
import { mapUrl } from "@/lib/event-detail";
import { cn } from "@/lib/utils";
import type { PlacePin } from "./events-side-rail";

export function tileLayerConfig() {
  return {
    url: "/api/map-tiles/{z}/{x}/{y}.png",
    options: {
      maxZoom: 18,
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    },
  };
}

export function pinIconHtml(pin: PlacePin): string {
  return (
    '<div style="width:44px;height:44px;display:flex;align-items:center;justify-content:center">' +
    '<span style="width:30px;height:30px;border-radius:9999px;background:#a83818;border:2px solid #fffaf0;color:#fff;' +
    `font:700 12px/1 sans-serif;display:flex;align-items:center;justify-content:center">${pin.count}</span></div>`
  );
}

export function pinAriaLabel(pin: PlacePin): string {
  return `${pin.label}: ${pin.count} events`;
}

export type FitPlan =
  | { kind: "view"; zoom: number; center: [number, number] }
  | { kind: "bounds"; bounds: [number, number][]; padding: number; maxZoom: number };

export function fitPlan(pins: PlacePin[]): FitPlan {
  if (pins.length === 1) return { kind: "view", zoom: 13, center: [pins[0].lat, pins[0].lon] };
  return { kind: "bounds", bounds: pins.map((p) => [p.lat, p.lon] as [number, number]), padding: 32, maxZoom: 14 };
}

const STEP = 0.0004;

/** Offsets pins sharing exact coordinates onto a ring (0.0004° steps) so each stays tappable; deterministic. */
export function jitterPins(pins: PlacePin[]): PlacePin[] {
  const seen = new Map<string, number>();
  return pins.map((p) => {
    const k = `${p.lat},${p.lon}`;
    const n = seen.get(k) ?? 0;
    seen.set(k, n + 1);
    if (n === 0) return p;
    const ring = Math.ceil(n / 6);
    const angle = ((n - 1) % 6) * (Math.PI / 3);
    return { ...p, lat: p.lat + Math.sin(angle) * STEP * ring, lon: p.lon + Math.cos(angle) * STEP * ring };
  });
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export function mountPlacesMap(L: any, container: HTMLElement, pins: PlacePin[], _opts?: Record<string, unknown>): () => void {
  if (pins.length === 0) return () => {};
  const map = L.map(container);
  const tiles = tileLayerConfig();
  L.tileLayer(tiles.url, tiles.options).addTo(map);
  for (const pin of jitterPins(pins)) {
    const url = pin.url || mapUrl({ venueName: pin.label, lat: pin.lat, lon: pin.lon } as unknown as FfEvent["location"]);
    const open = () => window.open(url, "_blank", "noopener,noreferrer");
    const marker = L.marker([pin.lat, pin.lon], {
      icon: L.divIcon({ html: pinIconHtml(pin), className: "", iconSize: [44, 44], iconAnchor: [22, 22] }),
      keyboard: true,
    });
    marker.on("add", () => {
      const el = marker.getElement?.();
      if (!el) return;
      el.setAttribute("aria-label", pinAriaLabel(pin));
      el.setAttribute("role", "button");
      el.addEventListener?.("keydown", (e: KeyboardEvent) => {
        if (e.key === "Enter") open();
      });
    });
    marker.on("click", open);
    marker.on("keypress", (e: any) => {
      if (e?.originalEvent?.key === "Enter") open();
    });
    marker.addTo(map);
  }
  const plan = fitPlan(pins);
  if (plan.kind === "view") map.setView(plan.center, plan.zoom);
  else map.fitBounds(plan.bounds, { padding: [plan.padding, plan.padding], maxZoom: plan.maxZoom });
  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(container);
  return () => {
    ro.disconnect();
    map.remove();
  };
}

export function PlacesMap({ pins, className, testId }: { pins: PlacePin[]; className?: string; testId?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const pinsKey = JSON.stringify(pins);
  useEffect(() => {
    let cancelled = false;
    let cleanup: (() => void) | undefined;
    (async () => {
      try {
        const L = (await import("leaflet")).default;
        await import("leaflet/dist/leaflet.css");
        if (cancelled || !ref.current) return;
        cleanup = mountPlacesMap(L, ref.current, pins);
      } catch {
        // The footer and list remain the fallback.
      }
    })();
    return () => {
      cancelled = true;
      try {
        cleanup?.();
      } catch {
        /* ignore */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinsKey]);
  return (
    <div
      ref={ref}
      role="img"
      aria-label={`Map of ${pins.length} places`}
      className={cn("relative z-0 w-full overflow-hidden rounded-[14px] border", PAGE, LINE, className)}
      data-testid={testId}
    />
  );
}
