import { beforeEach, describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { queryKeys } from "@/lib/api";
import { toISODateString } from "@/lib/format";
import { SAMPLE_EVENT } from "@shared/events";
import { DEFAULT_BROWSE, DEFAULT_FILTERS, type EventsBrowse } from "@/lib/events-filters";

// Server rendering always reads the hook's initial snapshot, so stand in a controllable value.
const stored = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@/hooks/use-session-state", () => ({
  useSessionState: (_key: string, initial: unknown) => [stored.value ?? initial, () => {}],
}));

// Vitest's esbuild transform uses the classic JSX runtime, which needs a global React.
(globalThis as { React?: typeof React }).React = React;
vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
const { default: EventsPage, splitClasses, applyFilterPatch, applyQuickPickToBrowse, agendaDayLabel } = await import("./events");

// A withdrawn item keeps the page on the Overview without needing a full event fixture.
const withdrawn = { eventId: "e1", withdrawn: true, response: "going", rec: {}, event: { category: "parks-outdoors" } };

function render(
  people: { id: string; name: string; birthday?: string }[],
  opts: { items?: unknown[]; prefs?: unknown; path?: string; settings?: unknown; counts?: unknown } = {},
): string {
  const client = new QueryClient();
  client.setQueryData(queryKeys.events.status(), { sharingEnabled: true, counts: opts.counts ?? { new: 0, going: 0, changed: 0 } });
  if (opts.settings) client.setQueryData(queryKeys.settings(), opts.settings);
  const list = opts.items ?? [withdrawn];
  client.setQueryData(queryKeys.events.items({}), list);
  client.setQueryData(queryKeys.events.items({ includeHidden: true }), list);
  if (opts.prefs) client.setQueryData(queryKeys.events.preferences(), opts.prefs);
  client.setQueryData(queryKeys.people(), people);
  return renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(Router, { ssrPath: opts.path ?? "/" }, React.createElement(EventsPage)),
    ),
  );
}

const has = (html: string, testId: string) => html.includes(`data-testid="${testId}"`);
const two = [
  { id: "a", name: "Ann", birthday: "1985-03-01" },
  { id: "b", name: "Ben", birthday: "2018-06-01" },
];

describe("Events page filters", () => {
  beforeEach(() => {
    stored.value = null;
  });

  it("renders the header, the discovery pills, and For with two birthdays", () => {
    const html = render(two);
    expect(html).toContain("Events near me");
    for (const k of ["when", "what", "far", "cost"]) expect(has(html, `events-pill-${k}`)).toBe(true);
    for (const v of ["agenda", "month", "day"]) expect(has(html, `events-view-${v}`)).toBe(true);
    expect(html).toContain('aria-label="Who is it for"');
    expect(html).toContain("All topics");
    expect(html).toContain("Clear all");
  });

  it("hides For with fewer than two people who have a birthday", () => {
    expect(render([two[0], { id: "c", name: "Cy" }])).not.toContain('aria-label="Who is it for"');
    expect(render([two[0]])).not.toContain('aria-label="Who is it for"');
  });

  it("shows the summary with city and counts", () => {
    const html = render(two, { settings: { location: { city: "Portland" } }, counts: { new: 3, going: 2, changed: 1 } });
    const text = html.replace(/<[^>]+>/g, "");
    expect(text).toContain("Portland · 3 new · 2 going · 1 changed");
  });

  it("omits the city without settings data", () => {
    const html = render(two, { counts: { new: 3, going: 2, changed: 1 } });
    const text = html.replace(/<[^>]+>/g, "");
    expect(text).toContain("3 new · 2 going · 1 changed");
    expect(text).not.toContain(" · 3 new");
  });

  it("renders the Show tablist with the selected tab", () => {
    stored.value = { ...DEFAULT_BROWSE, filters: { ...DEFAULT_FILTERS, response: "going" } } satisfies EventsBrowse;
    const html = render(two);
    expect(html).toContain('role="tablist" aria-label="Show"');
    expect(html).toMatch(/aria-selected="true"[^>]*data-testid="events-show-going"/);
    expect(html).toMatch(/aria-selected="false"[^>]*data-testid="events-show-active"/);
  });

  it("a range When jumps the selected day to the range start, clamped to today", () => {
    const b = { ...DEFAULT_BROWSE, selectedDate: "2026-11-02" } satisfies EventsBrowse;
    const r = applyFilterPatch(b, { when: "range", range: { from: "2026-12-20", to: "2026-12-30" } }, "2026-11-01");
    expect(r.selectedDate).toBe("2026-12-20");
    expect(r.month).toBe("2026-12-01");
    const past = applyFilterPatch(b, { when: "range", range: { from: "2026-10-01", to: "2026-12-30" } }, "2026-11-01");
    expect(past.selectedDate).toBe("2026-11-01");
  });

  it("a When change searches allowed days from today, not from the selection", () => {
    const today = "2026-12-05";
    for (const sel of ["2026-11-20", today, "2026-12-28"]) {
      const b = { ...DEFAULT_BROWSE, selectedDate: sel, month: `${sel.slice(0, 7)}-01` } satisfies EventsBrowse;
      const r = applyQuickPickToBrowse(b, "close-today", today);
      expect(r.selectedDate).toBe(today);
      expect(r.month).toBe("2026-12-01");
      expect(r.filters.when).toBe("today");
      expect(r.filters.distance).toBe("close");
      expect(applyFilterPatch(b, { when: "today" }, today).selectedDate).toBe(today);
    }
    const nov = { ...DEFAULT_BROWSE, selectedDate: "2027-01-20", month: "2027-01-01" } satisfies EventsBrowse;
    expect(applyFilterPatch(nov, { when: "next-7" }, "2026-12-30").month).toBe("2026-12-01");
  });

  it("unknown quick pick leaves browse unchanged", () => {
    const b = { ...DEFAULT_BROWSE, selectedDate: "2026-12-01" } satisfies EventsBrowse;
    expect(applyQuickPickToBrowse(b, "nope", "2026-12-05")).toBe(b);
  });
});

describe("Events page days", () => {
  beforeEach(() => {
    stored.value = null;
  });

  it("renders Month view with a disallowed selected day", () => {
    stored.value = {
      ...DEFAULT_BROWSE,
      view: "month",
      selectedDate: "2026-10-12",
      month: "2026-10-01",
      filters: { ...DEFAULT_FILTERS, when: "weekends" },
    } satisfies EventsBrowse;
    const html = render(two);
    expect(has(html, "events-month")).toBe(true);
    expect(has(html, "events-month-cell-2026-10-12")).toBe(true);
  });
});

describe("Events page trip ideas and empty states", () => {
  const tripBrowse = (view: "month" | "agenda", kind: "day-trip" | "weekend" | "all") =>
    ({ ...DEFAULT_BROWSE, view, filters: { ...DEFAULT_FILTERS, kind } }) satisfies EventsBrowse;

  beforeEach(() => {
    stored.value = null;
  });

  it("Month with a trip chip and no ideas explains and hides the grid", () => {
    stored.value = tripBrowse("month", "day-trip");
    const html = render(two, { prefs: { tripsEnabled: true } });
    expect(has(html, "events-trips-none")).toBe(true);
    expect(html).toContain("No trip ideas yet. We research a new one each morning.");
    expect(has(html, "events-month")).toBe(false);
  });

  it("says trips are off, with a settings link, when tripsEnabled is false", () => {
    stored.value = tripBrowse("weekend", "weekend");
    const html = render(two, { prefs: { tripsEnabled: false } });
    expect(has(html, "events-trips-none")).toBe(true);
    expect(html).toContain("Trip ideas are off");
    expect(html).toContain("settings?section=apps&amp;app=events");
  });

  it("shows no trip message without a trip chip", () => {
    stored.value = { ...DEFAULT_BROWSE, view: "month" } satisfies EventsBrowse;
    expect(has(render(two), "events-trips-none")).toBe(false);
  });

  it("shows Clear filters when nothing matches, in both views", () => {
    for (const view of ["agenda", "month"] as const) {
      stored.value = { ...DEFAULT_BROWSE, view, filters: { ...DEFAULT_FILTERS, cost: "free" } };
      const html = render(two);
      expect(html).toContain("No events match these filters.");
      expect(has(html, "events-none-match-clear")).toBe(true);
    }
  });
});

describe("Events page ongoing classes", () => {
  const TODAY = "2026-11-01";
  const mk = (id: string, title: string, schedule: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    ({
      eventId: id,
      withdrawn: false,
      response: "none",
      rec: {},
      event: {
        ...SAMPLE_EVENT,
        title,
        tags: [],
        schedule: { timezone: "UTC", allDay: false, occurrences: [], ...schedule },
        ...extra,
      },
    }) as never;
  // No occurrences, all-day start: a class that runs on an ongoing basis.
  const ongoing = mk("c1", "Toddler art class", { start: "2099-01-05", allDay: true, end: "2099-12-31" });
  const sessions = mk("c2", "Swim lessons", {
    start: "2099-01-06T10:00:00Z",
    occurrences: [{ start: "2099-01-06T10:00:00Z", end: "2099-01-06T11:00:00Z" }],
  });
  const plain = mk("p1", "Park picnic", { start: "2099-01-07T10:00:00Z", end: "2099-01-07T12:00:00Z" });
  const signUpOnly = mk(
    "s1",
    "Open house",
    { start: "2099-01-08", allDay: true },
    { cost: { ...SAMPLE_EVENT.cost, registrationRequired: true } },
  );
  const all = [ongoing, sessions, plain, signUpOnly] as { eventId: string }[];
  const ids = (xs: { eventId: string }[]) => xs.map((x) => x.eventId);

  beforeEach(() => {
    stored.value = null;
  });

  it("keeps ongoing classes off the calendar but passes them to the side panel and shelf", () => {
    const r = splitClasses(all as never, "all", TODAY);
    expect(ids(r.calendarItems)).toEqual(["c2", "p1", "s1"]);
    expect(ids(r.dated)).toEqual(["c1", "c2", "p1", "s1"]);
    expect(ids(r.classItems)).toEqual(["c1"]);
  });

  it("keeps classes with session dates on the calendar", () => {
    const r = splitClasses(all as never, "all", TODAY);
    expect(ids(r.calendarItems)).toContain("c2");
    expect(ids(r.classItems)).not.toContain("c2");
  });

  it("drops ongoing classes with no day left from today", () => {
    const past = mk("c3", "Old class", { start: "2020-01-05", allDay: true, end: "2020-01-06" });
    expect(ids(splitClasses([past], "all", TODAY).classItems)).toEqual([]);
  });

  it("with What on Classes & sign-ups, the shelf lists every sign-up item without a session", () => {
    const r = splitClasses(all as never, "classes", TODAY);
    expect(ids(r.classItems)).toEqual(["c1", "s1"]);
  });

  it("Agenda shows the capped shelf and leaves ongoing classes out of the lists", () => {
    stored.value = { ...DEFAULT_BROWSE, view: "agenda" } satisfies EventsBrowse;
    const html = render(two, { items: all });
    expect(has(html, "events-classes")).toBe(true);
    expect(has(html, "events-class-c1")).toBe(true);
    expect(has(html, "events-agenda-row-c1")).toBe(false);
    expect(has(html, "events-agenda-row-c2")).toBe(true);
    expect(html).not.toContain("events-classes-all");
  });

  it("Agenda shows See all when more than four classes", () => {
    stored.value = { ...DEFAULT_BROWSE, view: "agenda" } satisfies EventsBrowse;
    const many = Array.from({ length: 5 }, (_, i) =>
      mk(`m${i}`, `Class ${i}`, { start: "2099-01-05", allDay: true, end: "2099-12-31" }),
    );
    const html = render(two, { items: many });
    expect(has(html, "events-classes-all")).toBe(true);
    expect(html).toContain("See all 5");
    expect(has(html, "events-class-m4")).toBe(false);
  });

  it("with What on Classes & sign-ups, both views show the full shelf above the calendar", () => {
    const many = Array.from({ length: 5 }, (_, i) =>
      mk(`m${i}`, `Class ${i}`, { start: "2099-01-05", allDay: true, end: "2099-12-31" }),
    );
    for (const view of ["agenda", "month"] as const) {
      stored.value = { ...DEFAULT_BROWSE, view, filters: { ...DEFAULT_FILTERS, kind: "classes" } } satisfies EventsBrowse;
      const html = render(two, { items: many });
      expect(has(html, "events-class-m4")).toBe(true);
      expect(has(html, "events-classes-all")).toBe(false);
    }
    stored.value = { ...DEFAULT_BROWSE, view: "month", filters: { ...DEFAULT_FILTERS, kind: "classes" } } satisfies EventsBrowse;
    const html = render(two, { items: many });
    expect(html.indexOf('data-testid="events-classes"')).toBeLessThan(html.indexOf('data-testid="events-month"'));
  });
});

describe("Events page day route", () => {
  beforeEach(() => {
    stored.value = null;
  });

  it("renders the day view inside the overview with title row and filters", () => {
    const html = render(two, { path: "/day/2026-11-05" });
    expect(has(html, "events-day-view")).toBe(true);
    expect(has(html, "events-view-day")).toBe(true);
    expect(has(html, "events-view-agenda")).toBe(true);
    expect(has(html, "events-pill-when")).toBe(true);
    expect(html).toContain("Thursday, November 5");
  });

  it("redirects a bad date and a bare /day to the overview", () => {
    for (const path of ["/day/2026-02-31", "/day/nope", "/day"]) {
      const html = render(two, { path });
      expect(has(html, "events-day-view")).toBe(false);
      expect(has(html, "events-overview")).toBe(false);
    }
  });

  it("marks the selected month cell and links agenda headings to the day", () => {
    stored.value = { ...DEFAULT_BROWSE, view: "month", selectedDate: "2026-11-05", month: "2026-11-01" } satisfies EventsBrowse;
    const month = render(two);
    expect(month).not.toContain("Open full day");
    expect(month).toMatch(/<button[^>]*aria-pressed="true"[^>]*data-testid="events-month-cell-2026-11-05"/);

    const soon = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    const item = {
      eventId: "g1",
      withdrawn: false,
      response: "none",
      rec: {},
      event: {
        ...SAMPLE_EVENT,
        tags: [],
        schedule: { timezone: "UTC", allDay: false, occurrences: [], start: `${soon}T12:00:00Z`, end: `${soon}T13:00:00Z` },
      },
    } as never;
    stored.value = { ...DEFAULT_BROWSE, view: "agenda" } satisfies EventsBrowse;
    expect(render(two, { items: [item] })).toContain(`href="/day/${soon}"`);

    const today = toISODateString(new Date()); // local date, as useToday() uses
    const todayItem = { ...(item as object), eventId: "g2", event: { ...SAMPLE_EVENT, tags: [], schedule: { timezone: "UTC", allDay: true, occurrences: [], start: today } } } as never;
    expect(render(two, { items: [todayItem] })).toContain("Today · ");
  });
});

describe("agendaDayLabel", () => {
  it("prefixes today and uses the short form otherwise", () => {
    expect(agendaDayLabel("2026-12-05", "2026-12-05")).toBe("Today · Sat, Dec 5");
    expect(agendaDayLabel("2026-12-06", "2026-12-05")).toBe("Sun, Dec 6");
  });
});

describe("Events page counts and height", () => {
  const mkItem = (id: string, schedule: Record<string, unknown>) =>
    ({
      eventId: id,
      withdrawn: false,
      response: "none",
      rec: {},
      event: {
        ...SAMPLE_EVENT,
        title: id,
        tags: [],
        schedule: { timezone: "UTC", allDay: true, occurrences: [], ...schedule },
      },
    }) as never;

  it("leaves a past class out of the shown count", () => {
    const future = mkItem("f1", { start: "2099-01-05", end: "2099-12-31" });
    const past = mkItem("p1", { start: "2020-01-05", end: "2020-01-06" });
    stored.value = { ...DEFAULT_BROWSE, view: "agenda", filters: { ...DEFAULT_FILTERS, cost: "free" } };
    const html = render(two, { items: [future, past] });
    expect(html).toMatch(/\d of 1 events/);
    expect(html).not.toMatch(/of 2 events/);
  });

  it("gives the overview min-h-full", () => {
    const html = render(two);
    const m = html.match(/class="([^"]*)"\s+data-testid="events-overview"/);
    expect(m?.[1].split(" ")).toContain("min-h-full");
  });

  it("wraps the main column and side rail in the 1360px flex layout", () => {
    const html = render(two);
    expect(html).toContain("mx-auto max-w-[1360px]");
    expect(html).toContain("flex flex-wrap items-start gap-6");
    expect(html).toContain("min-w-0 flex-[999_1_600px]");
    expect(html).toContain("max-w-[420px] flex-[1_1_320px]");
    expect(has(html, "events-side-rail")).toBe(true);
    expect(html).toContain("Quick picks");
  });
});
