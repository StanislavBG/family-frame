import { describe, expect, it, vi, afterEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mapUrl } from "@/lib/event-detail";
import { fitPlan, jitterPins, mountPlacesMap, pinAriaLabel, pinIconHtml, PlacesMap, tileLayerConfig } from "./events-places-map";
import type { PlacePin } from "./events-side-rail";

(globalThis as { React?: typeof React }).React = React;

const pin = (key: string, lat: number, lon: number, count = 1): PlacePin => ({
  key, label: `${key}, X`, count, lat, lon,
  url: mapUrl({ venueName: key, city: "X", lat, lon } as never),
});

describe("pure helpers", () => {
  it("tileLayerConfig uses our proxy", () => {
    expect(tileLayerConfig()).toEqual({
      url: "/api/map-tiles/{z}/{x}/{y}.png",
      options: { maxZoom: 18, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' },
    });
  });
  it("pin icon and label", () => {
    const html = pinIconHtml(pin("Park", 1, 2, 7));
    expect(html).toContain("44px");
    expect(html).toContain("30px");
    expect(html).toContain("#a83818");
    expect(html).toContain(">7<");
    expect(pinAriaLabel(pin("Park", 1, 2, 7))).toBe("Park, X: 7 events");
  });
  it("fitPlan", () => {
    expect(fitPlan([pin("a", 1, 2)])).toEqual({ kind: "view", zoom: 13, center: [1, 2] });
    expect(fitPlan([pin("a", 1, 2), pin("b", 3, 4)])).toEqual({ kind: "bounds", bounds: [[1, 2], [3, 4]], padding: 32, maxZoom: 14 });
  });
  it("jitterPins separates identical coordinates deterministically", () => {
    const input = [pin("a", 1, 2), pin("b", 1, 2), pin("c", 1, 2), pin("d", 5, 5)];
    const out = jitterPins(input);
    expect(jitterPins(input)).toEqual(out);
    expect(new Set(out.map((p) => `${p.lat},${p.lon}`)).size).toBe(4);
    expect(out[0]).toMatchObject({ lat: 1, lon: 2 });
    expect(out[3]).toMatchObject({ lat: 5, lon: 5 });
    for (const p of out.slice(1, 3)) expect(Math.hypot(p.lat - 1, p.lon - 2)).toBeCloseTo(0.0004, 6);
  });
});

function fakeL() {
  const calls: Record<string, unknown[][]> = { tileLayer: [], setView: [], fitBounds: [], marker: [], invalidateSize: [], remove: [] };
  const markers: { handlers: Record<string, (e?: unknown) => void>; el: { attrs: Record<string, string>; setAttribute: (k: string, v: string) => void; addEventListener: (t: string, f: (e: unknown) => void) => void; keydown?: (e: unknown) => void } }[] = [];
  const map = {
    setView: (...a: unknown[]) => calls.setView.push(a),
    fitBounds: (...a: unknown[]) => calls.fitBounds.push(a),
    invalidateSize: () => calls.invalidateSize.push([]),
    remove: () => calls.remove.push([]),
  };
  const L = {
    map: vi.fn(() => map),
    tileLayer: (...a: unknown[]) => { calls.tileLayer.push(a); return { addTo: () => {} }; },
    divIcon: (o: unknown) => ({ divIcon: o }),
    marker: (...a: unknown[]) => {
      calls.marker.push(a);
      const el = { attrs: {} as Record<string, string>, setAttribute(k: string, v: string) { this.attrs[k] = v; }, addEventListener(t: string, f: (e: unknown) => void) { if (t === "keydown") el.keydown = f; } } as (typeof markers)[number]["el"];
      const m = { handlers: {} as Record<string, (e?: unknown) => void>, el };
      markers.push(m);
      const api = {
        on: (ev: string, f: (e?: unknown) => void) => { m.handlers[ev] = f; return api; },
        getElement: () => el,
        addTo: () => { m.handlers.add?.(); return api; },
      };
      return api;
    },
  };
  return { L, calls, markers };
}

class FakeRO {
  static last: FakeRO;
  observed: unknown[] = [];
  disconnected = false;
  constructor(public cb: () => void) { FakeRO.last = this; }
  observe(t: unknown) { this.observed.push(t); }
  disconnect() { this.disconnected = true; }
}

describe("mountPlacesMap", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("builds the map, markers and cleanup", () => {
    vi.stubGlobal("ResizeObserver", FakeRO);
    const open = vi.fn();
    vi.stubGlobal("window", { open });
    const { L, calls, markers } = fakeL();
    const container = {} as HTMLElement;
    const pins = [pin("a", 1, 2, 3), pin("b", 3, 4)];
    const cleanup = mountPlacesMap(L, container, pins);
    expect(calls.tileLayer[0]).toEqual([tileLayerConfig().url, tileLayerConfig().options]);
    expect(calls.fitBounds[0]).toEqual([[[1, 2], [3, 4]], { padding: [32, 32], maxZoom: 14 }]);
    expect(calls.marker).toHaveLength(2);
    expect((calls.marker[0][1] as { keyboard: boolean }).keyboard).toBe(true);
    expect(markers[0].el.attrs).toEqual({ "aria-label": "a, X: 3 events", role: "button" });
    markers[0].handlers.click();
    expect(open).toHaveBeenCalledWith(mapUrl({ venueName: "a", city: "X", lat: 1, lon: 2 } as never), "_blank", "noopener,noreferrer");
    open.mockClear();
    const enter = { key: "Enter", preventDefault: vi.fn() };
    markers[1].el.keydown?.(enter);
    // Leaflet fires its own keypress for the same physical key; it must not open a second tab.
    markers[1].handlers.keypress?.({ originalEvent: enter });
    expect(open).toHaveBeenCalledTimes(1);
    expect(enter.preventDefault).toHaveBeenCalled();
    open.mockClear();
    const space = { key: " ", preventDefault: vi.fn() };
    markers[1].el.keydown?.(space);
    markers[1].handlers.keypress?.({ originalEvent: space });
    expect(open).toHaveBeenCalledTimes(1);
    expect(space.preventDefault).toHaveBeenCalled();
    markers[1].el.keydown?.({ key: "a", preventDefault: vi.fn() });
    expect(open).toHaveBeenCalledTimes(1);
    expect(FakeRO.last.observed).toEqual([container]);
    FakeRO.last.cb();
    expect(calls.invalidateSize).toHaveLength(1);
    cleanup();
    expect(calls.remove).toHaveLength(1);
    expect(FakeRO.last.disconnected).toBe(true);
  });
  it("one pin uses setView; zero pins creates no map", () => {
    vi.stubGlobal("ResizeObserver", FakeRO);
    const one = fakeL();
    mountPlacesMap(one.L, {} as HTMLElement, [pin("a", 1, 2)]);
    expect(one.calls.setView[0]).toEqual([[1, 2], 13]);
    const none = fakeL();
    mountPlacesMap(none.L, {} as HTMLElement, [])();
    expect(none.L.map).not.toHaveBeenCalled();
  });
});

describe("PlacesMap SSR", () => {
  it("renders the container without loading leaflet", () => {
    const html = renderToStaticMarkup(React.createElement(PlacesMap, { pins: [pin("a", 1, 2), pin("b", 3, 4)], className: "h-[260px]", testId: "m" }));
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Map of 2 places"');
    expect(html).toContain("h-[260px]");
    expect(html).toContain('data-testid="m"');
  });
});
