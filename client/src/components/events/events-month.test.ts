import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SAMPLE_EVENT } from "@shared/events";
import { EventsMonth } from "./events-month";

(globalThis as { React?: typeof React }).React = React;

const mk = (id: string, title: string, day: string) =>
  ({
    eventId: id,
    withdrawn: false,
    response: "going",
    rec: {},
    hasUnseenUpdate: true,
    event: {
      ...SAMPLE_EVENT,
      title,
      tags: [],
      schedule: { timezone: "UTC", allDay: false, occurrences: [], start: `${day}T10:00:00Z`, end: `${day}T11:00:00Z` },
    },
  }) as never;

const items = [
  mk("a", "Alpha", "2026-12-10"),
  mk("b", "Bravo", "2026-12-10"),
  mk("c", "Charlie", "2026-12-10"),
  mk("d", "Delta", "2026-12-12"),
];

const render = (extra: Partial<Parameters<typeof EventsMonth>[0]> = {}) =>
  renderToStaticMarkup(
    React.createElement(EventsMonth, {
      items,
      monthIso: "2026-12-01",
      onMonthChange: () => {},
      weekStartsMonday: true,
      selectedDate: "2026-12-12",
      onOpenDay: () => {},
      todayIso: "2026-12-05",
      ...extra,
    }),
  );

const cell = (html: string, iso: string) => {
  const m = html.match(new RegExp(`<button[^>]*data-testid="events-month-cell-${iso}"[^>]*>.*?</button>`));
  return m?.[0] ?? "";
};

describe("EventsMonth", () => {
  it("renders header buttons", () => {
    const html = render();
    expect(html).toContain('aria-label="Previous month"');
    expect(html).toContain('aria-label="Next month"');
  });

  it("shows singular/plural counts and at most 2 previews", () => {
    const html = render();
    const ten = cell(html, "2026-12-10");
    expect(ten).toContain("3 events");
    expect(ten).toContain("Alpha");
    expect(ten).toContain("Bravo");
    expect(ten).not.toContain("Charlie");
    expect(cell(html, "2026-12-12")).toContain("1 event<");
    expect(cell(html, "2026-12-11")).not.toContain("events-month-count");
  });

  it("styles today, selected and past days", () => {
    const html = render();
    expect(cell(html, "2026-12-05")).toContain("border-2 border-[#1a1612]");
    expect(cell(html, "2026-12-05")).toContain('aria-current="date"');
    expect(cell(html, "2026-12-12")).toContain("bg-[#1a1612]");
    expect(cell(html, "2026-12-12")).toContain("bg-white/20");
    expect(cell(html, "2026-12-01")).toContain("opacity-60");
    expect(cell(html, "2026-12-20")).not.toContain("opacity-60");
  });

  it("has no links or markers inside day buttons and out-of-month cells are not buttons", () => {
    const html = render();
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("Changed");
    expect(html).not.toMatch(/<button[^>]*events-month-cell-2026-11-30/);
    expect(html).toContain('data-testid="events-month-cell-2026-11-30"');
  });

  it("renders a disallowed day as a button with no count or previews", () => {
    const html = render({ isDayShown: (iso) => iso !== "2026-12-10" });
    const ten = cell(html, "2026-12-10");
    expect(ten).toMatch(/^<button/);
    expect(ten).not.toContain("events-month-count");
    expect(ten).not.toContain("Alpha");
  });
});

describe("EventsMonth dark-mode pairs", () => {
  const src = readFileSync(fileURLToPath(new URL("./events-month.tsx", import.meta.url)), "utf8");
  const literals = [...src.matchAll(/"([^"\n]*)"/g)].map((m) => m[1]);

  it("pairs every literal light colour with a dark: token of the same kind", () => {
    const colored = literals.filter((s) => /(^|\s)(bg-\[#|text-\[#|border-\[#|bg-white)/.test(s));
    expect(colored.length).toBeGreaterThan(0);
    for (const s of colored) {
      const tokens = s.split(/\s+/);
      for (const kind of ["bg", "text", "border"]) {
        const light = tokens.some((t) => t.startsWith(`${kind}-[#`) || (kind === "bg" && t.startsWith("bg-white")));
        if (light) expect(tokens.some((t) => t.startsWith(`dark:${kind}-`)), `${kind} in "${s}"`).toBe(true);
      }
    }
  });

  it("selected cell and its chips read dark text on the cream fill", () => {
    const html = render({ selectedDate: "2026-12-10" });
    const ten = cell(html, "2026-12-10");
    const btnClass = ten.match(/^<button[^>]*class="([^"]*)"/)?.[1].split(" ") ?? [];
    expect(btnClass).toContain("dark:text-background");
    expect(btnClass).toContain("dark:bg-foreground");
    const chip = ten.match(/<span class="([^"]*)" data-testid="events-month-preview-a"/)?.[1].split(" ") ?? [];
    expect(chip).toContain("dark:text-background");
    expect(chip).toContain("dark:bg-background/15");
  });
});
