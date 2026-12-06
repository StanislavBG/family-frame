import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { SAMPLE_EVENT } from "@shared/events";
import { QUICK_PICKS } from "@/lib/events-filters";
import { cn } from "@/lib/utils";
import { DIALOG_CONTENT_CLASS, EventsSideRail, PlacesDialogBody, PlacesList, placePins, weekPlans } from "./events-side-rail";

(globalThis as { React?: typeof React }).React = React;

const mk = (id: string, loc: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({
    eventId: id,
    withdrawn: false,
    response: "none",
    rec: {},
    ...extra,
    event: {
      ...SAMPLE_EVENT,
      title: `T-${id}`,
      location: { ...SAMPLE_EVENT.location, address: undefined, region: undefined, postalCode: undefined, online: false, ...loc },
      schedule: { timezone: "UTC", allDay: false, occurrences: [], start: "2026-12-06T10:00:00Z", end: "2026-12-06T11:00:00Z" },
      ...((extra.event as object) ?? {}),
    },
  }) as never;

const render = (el: React.ReactElement) => renderToStaticMarkup(React.createElement(Router, { ssrPath: "/" }, el));

describe("placePins", () => {
  it("groups by venue+city, sorts by count, and scales the padded bounding box", () => {
    const pins = placePins([
      mk("a", { venueName: "Park", city: "X", lat: 0, lon: 0 }),
      mk("b", { venueName: "Park", city: "X", lat: 0, lon: 0 }),
      mk("c", { venueName: "Zoo", city: "X", lat: 10, lon: 20 }),
      mk("d", { venueName: "Hall", city: "X", lat: 5, lon: 10 }),
    ]);
    expect(pins.map((p) => [p.label, p.count])).toEqual([["Park, X", 2], ["Hall, X", 1], ["Zoo, X", 1]]);
    expect(pins[0]).toMatchObject({ x: 5, y: 95, lat: 0, lon: 0 });
    expect(pins[2]).toMatchObject({ lat: 10, lon: 20 });
    expect(pins[1]).toMatchObject({ x: 50, y: 50 });
    expect(pins[2]).toMatchObject({ x: 95, y: 5 });
  });
  it("puts a single place at 50/50 and skips online or partial coordinates", () => {
    const pins = placePins([
      mk("a", { venueName: "Park", city: "X", lat: 3, lon: 4 }),
      mk("b", { venueName: "Web", city: "X", lat: 9, lon: 9, online: true }),
      mk("c", { venueName: "Half", city: "X", lat: 9, lon: undefined }),
      mk("d", { venueName: "None", city: "X", lat: undefined, lon: undefined }),
    ]);
    expect(pins).toHaveLength(1);
    expect(pins[0]).toMatchObject({ key: expect.any(String), label: "Park, X", count: 1, x: 50, y: 50 });
  });
  it("caps at 30 pins", () => {
    const items = Array.from({ length: 40 }, (_, i) => mk(`i${i}`, { venueName: `V${i}`, city: "X", lat: i, lon: i }));
    expect(placePins(items)).toHaveLength(30);
  });
});

describe("map markup", () => {
  const pins = placePins([mk("a", { venueName: "Park", city: "X", lat: 3, lon: 4 })]);
  it("dialog layout keeps the map fixed and scrolls only the list", () => {
    const base = "fixed grid w-full max-w-lg gap-4 border bg-background p-6";
    const merged = cn(base, DIALOG_CONTENT_CLASS).split(" ");
    expect(merged).toContain("flex");
    expect(merged).toContain("max-w-3xl");
    expect(merged).not.toContain("grid");
    expect(merged).not.toContain("max-w-lg");
    const html = render(React.createElement(PlacesDialogBody, { pins }));
    for (const c of ["shrink-0", "h-[45vh]", "min-h-0", "flex-1", "overflow-y-auto", 'data-testid="events-places-list-scroll"', 'aria-label="Map of 1 places"'])
      expect(html).toContain(c);
  });
  it("lists places with map links", () => {
    const html = render(React.createElement(PlacesList, { pins }));
    expect(html).toContain("Park, X");
    expect(html).toContain("google.com/maps");
  });
});

describe("EventsSideRail", () => {
  const today = "2026-12-05";
  it("shows the empty map text, quick picks and empty week", () => {
    const html = render(React.createElement(EventsSideRail, { items: [], allItems: [], today, onQuickPick: () => {} }));
    expect(html).toContain('aria-label="Map"');
    expect(html).toContain("No mapped places for these filters");
    expect(html).toContain("One tap sets several filters at once.");
    for (const q of QUICK_PICKS) expect(html).toContain(q.name);
    expect(html.match(/min-h-12/g)).toHaveLength(QUICK_PICKS.length);
    expect(html).toContain("Nothing planned yet");
  });
  it("shows the places footer when pins exist", () => {
    const items = [mk("a", { venueName: "Park", city: "X", lat: 3, lon: 4 })];
    const html = render(React.createElement(EventsSideRail, { items, allItems: [], today, onQuickPick: () => {} }));
    expect(html).toContain("1 place");
    expect(html).toContain("Open map view");
  });
  it("lists going before interested within 7 days, excluding ongoing classes", () => {
    const sched = (start: string) => ({ event: { schedule: { timezone: "UTC", allDay: false, occurrences: [], start, end: undefined } } });
    const items = [
      mk("int", {}, { response: "interested", ...sched("2026-12-06T09:00:00Z") }),
      mk("go", {}, { response: "going", ...sched("2026-12-10T18:30:00Z") }),
      mk("late", {}, { response: "going", ...sched("2026-12-12T09:00:00Z") }),
      mk("none", {}, { response: "none", ...sched("2026-12-06T09:00:00Z") }),
      mk("cls", {}, { response: "going", event: { schedule: { timezone: "UTC", allDay: true, occurrences: [], start: "2026-01-01", end: "2026-01-02" } } }),
    ];
    expect(weekPlans(items, today).map((r) => r.item.eventId)).toEqual(["go", "int"]);
    const html = render(React.createElement(EventsSideRail, { items: [], allItems: items, today, onQuickPick: () => {} }));
    expect(html.indexOf("T-go")).toBeLessThan(html.indexOf("T-int"));
    expect(html).toContain("GOING");
    expect(html).toContain("SAVED");
    expect(html).toContain("Thu 6:30 PM");
    expect(html).not.toContain("T-cls");
    expect(html).not.toContain("T-late");
  });
});

describe("wall-display rules", () => {
  const today = "2026-12-05";
  const pin = (key: string, x: number, y: number) => ({ key, label: key, count: 1, x, y, url: "u" });
  it("map card renders a 260px map container and 44px list links", () => {
    const items = [mk("a", { venueName: "A", city: "X", lat: 3, lon: 4 })];
    const html = render(React.createElement(EventsSideRail, { items, allItems: [], today, onQuickPick: () => {} }));
    expect(html).toContain("h-[260px]");
    expect(html).toContain('role="img"');
    expect(render(React.createElement(PlacesList, { pins: placePins(items) }))).toContain("inline-flex min-h-11 items-center");
  });
  it("lists the top 3 places in the footer", () => {
    const items = ["A", "A", "A", "B", "B", "C", "D"].map((v, i) => mk(`i${i}`, { venueName: v, city: "X", lat: i, lon: i }));
    const html = render(React.createElement(EventsSideRail, { items, allItems: [], today, onQuickPick: () => {} }));
    expect(html).toContain("A, X · 3");
    expect(html).toContain("B, X · 2");
    expect(html).toContain("C, X · 1");
    expect(html).not.toContain("D, X · 1");
    const two = render(React.createElement(EventsSideRail, { items: items.slice(3, 5), allItems: [], today, onQuickPick: () => {} }));
    expect(two).toContain("B, X · 2");
    expect(two).not.toContain("A, X ·");
    const none = render(React.createElement(EventsSideRail, { items: [], allItems: [], today, onQuickPick: () => {} }));
    expect(none).toContain("No mapped places for these filters");
    expect(none).not.toContain("events-map-top");
    expect(none).not.toContain('role="img"');
  });
  it("Your week links are 44px tall", () => {
    const items = [mk("go", {}, { response: "going" })];
    const html = render(React.createElement(EventsSideRail, { items: [], allItems: items, today, onQuickPick: () => {} }));
    expect(html).toMatch(/href="\/go"[^>]*inline-flex min-h-11 items-center|inline-flex min-h-11 items-center[^>]*href="\/go"/);
  });
});
