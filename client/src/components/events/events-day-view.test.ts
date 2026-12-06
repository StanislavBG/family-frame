import { describe, it, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { SAMPLE_EVENT, type FfEvent } from "@shared/events";
import type { EventItem } from "@/lib/events";
import { EventsDayView } from "./events-day-view";

(globalThis as { React?: typeof React }).React = React;

function item(id: string, over: Partial<FfEvent> = {}): EventItem {
  return {
    eventId: id,
    event: { ...SAMPLE_EVENT, id, title: `Event ${id}`, ...over },
    rec: {} as EventItem["rec"],
    response: "none" as EventItem["response"],
    hasUnseenUpdate: false,
    withdrawn: false,
    recommendedAt: "2026-10-01T00:00:00Z",
  };
}

function render(
  items: EventItem[],
  dateIso: string,
  todayIso: string,
  extra: { trips?: EventItem[]; isDayShown?: (iso: string) => boolean } = {},
): string {
  return renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      React.createElement(
        Router,
        { ssrPath: "/" },
        React.createElement(EventsDayView, {
          items,
          trips: extra.trips ?? [],
          dateIso,
          todayIso,
          isDayShown: extra.isDayShown,
          onDateChange: () => {},
        }),
      ),
    ),
  );
}

// 2026-10-24 is a Saturday, 2026-10-23 a Friday.
describe("EventsDayView", () => {
  it("shows title, count, strip and a section card", () => {
    const html = render([item("s1")], "2026-10-24", "2026-10-24");
    expect(html).toContain("Saturday, October 24");
    expect(html).toContain("1 event");
    expect(html).toContain('data-testid="events-day-strip-2026-10-24"');
    expect(html).toContain('data-testid="events-day-strip-2026-10-30"');
    expect(html).toContain('aria-current="date"');
    expect(html).toContain("events-day-card-s1");
    expect(html).not.toContain("events-day-view-today");
  });

  it("offers Today when not on today", () => {
    expect(render([], "2026-10-25", "2026-10-24")).toContain("events-day-view-today");
  });

  it("lists trips on weekends only", () => {
    const trips = [item("t1", { title: "Coast trip" })];
    const sat = render([], "2026-10-24", "2026-10-23", { trips });
    expect(sat).toContain("Trip ideas for any weekend");
    expect(sat).toContain("Coast trip");
    expect(render([], "2026-10-23", "2026-10-23", { trips })).not.toContain("Trip ideas for any weekend");
  });

  it("says nothing is planned for an empty or disallowed day", () => {
    expect(render([], "2026-10-24", "2026-10-24")).toContain("Nothing planned for this day.");
    const html = render([item("s1")], "2026-10-24", "2026-10-24", { isDayShown: () => false });
    expect(html).toContain("Nothing planned for this day.");
    expect(html).not.toContain("events-day-card-s1");
  });

  it("counts events and classes apart, matching the strip", () => {
    const open = { timezone: "UTC", start: "2026-10-24", allDay: true, occurrences: [] } as FfEvent["schedule"];
    const klass = (id: string) => item(id, { title: `Swim class ${id}`, schedule: open });
    const html = render([item("s1"), klass("c1"), klass("c2")], "2026-10-24", "2026-10-24");
    expect(html).toMatch(/events-day-view-count[^>]*>1 event · 2 classes</);
    expect(html).not.toContain("Nothing planned for this day.");
    const only = render([klass("c1")], "2026-10-24", "2026-10-24");
    expect(only).toMatch(/events-day-view-count[^>]*>0 events · 1 class</);
    expect(only).not.toContain("Nothing planned for this day.");
  });

  it("renders week buttons and disables Previous week at today", () => {
    const html = render([item("s1")], "2026-10-24", "2026-10-24");
    expect(html).toContain('aria-label="Next week"');
    expect(html).toMatch(/aria-label="Previous week" aria-disabled="true"/);
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("1 event");
    expect(html).toMatch(/<h2[^>]*>Morning<\/h2>/);
    const later = render([], "2026-11-20", "2026-10-24");
    expect(later).toMatch(/aria-label="Previous week" aria-disabled="false"/);
  });

  it("keeps the strip usable on a phone", () => {
    const html = render([item("s1")], "2026-10-24", "2026-10-24");
    const nav = html.match(/<nav class="([^"]*)"[^>]*data-testid="events-day-strip"/);
    expect(nav?.[1]).toContain("minmax(2.75rem");
    expect(nav?.[1]).toContain("overflow-x-auto");
    const buttons = [...html.matchAll(/<button([^>]*data-testid="events-day-strip-\d{4}-\d\d-\d\d"[^>]*)>/g)];
    expect(buttons).toHaveLength(7);
    for (const [, attrs] of buttons) {
      expect(attrs).toContain("min-w-11");
      expect(attrs).toMatch(/aria-label="[^"]* events?"/);
    }
    expect(html).toContain('aria-label="Sat 24, 1 event"');
    expect(html).toContain('aria-label="Mon 26, 0 events"');
    expect(html).toMatch(/<span class="hidden sm:inline"> events?<\/span>/);
  });
});
