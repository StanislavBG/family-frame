import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { SAMPLE_EVENT } from "@shared/events";
import { EventsAgenda } from "./events-agenda";

(globalThis as { React?: typeof React }).React = React;

const item = {
  eventId: "a1",
  withdrawn: false,
  response: "none",
  rec: {},
  event: {
    ...SAMPLE_EVENT,
    title: "Story Time",
    category: SAMPLE_EVENT.category,
    location: { ...SAMPLE_EVENT.location, online: false, venueName: "Main Library", city: "" },
    cost: { ...SAMPLE_EVENT.cost, isFree: true },
    schedule: { timezone: "UTC", allDay: false, occurrences: [], start: "2026-12-05T10:00:00Z", end: "2026-12-05T11:30:00Z" },
  },
} as never;

const render = (groups: Parameters<typeof EventsAgenda>[0]["groups"]) =>
  renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      React.createElement(Router, { ssrPath: "/" }, React.createElement(EventsAgenda, { groups, onOpenDay: () => {} })),
    ),
  );

describe("EventsAgenda", () => {
  it("renders the Today heading, day link, count and row content", () => {
    const html = render([{ date: "2026-12-05", label: "Today · Saturday, December 5", items: [item] }]);
    expect(html).toContain("Today · Saturday, December 5");
    expect(html).toContain('href="/day/2026-12-05"');
    expect(html).toContain("1 event");
    expect(html).toContain("10:00 AM – 11:30 AM");
    expect(html).toContain('href="/a1"');
    expect(html).toContain("Story Time");
    expect(html).toContain("Main Library · Free");
    expect(html).toContain("events-interested-a1");
  });

  it("shows All day and plural counts", () => {
    const allDay = { ...(item as object), eventId: "a2", event: { ...(item as { event: object }).event, schedule: { timezone: "UTC", allDay: true, occurrences: [], start: "2026-12-06" } } } as never;
    const html = render([{ date: "2026-12-06", label: "Sunday, December 6", items: [allDay, { ...(allDay as object), eventId: "a3" } as never] }]);
    expect(html).toContain("All day");
    expect(html).toContain("2 events");
    expect(html).not.toContain("Today · ");
  });

  it("renders nothing for no groups", () => {
    expect(render([])).toBe("");
  });
});
