import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { SAMPLE_EVENT } from "@shared/events";
import { QUICK_PICKS } from "@/lib/events-filters";
import { EventsSideRail, PlacesList, PlacesSchematic, placePins, weekPlans } from "./events-side-rail";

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
    expect(pins[0]).toMatchObject({ x: 5, y: 95 });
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
  it("renders clay pins linking to Google Maps", () => {
    const html = render(React.createElement(PlacesSchematic, { pins, size: "card" }));
    expect(html).toContain('aria-label="Park, X: 1 events"');
    expect(html).toContain("https://www.google.com/maps/search/");
    expect(html).toContain("h-[260px]");
    expect(html).toContain("bg-[#a83818]");
    const full = render(React.createElement(PlacesSchematic, { pins, size: "full" }));
    expect(full).not.toContain("h-[260px]");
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
