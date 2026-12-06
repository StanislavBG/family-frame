import { describe, it, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EventsDiscoveryBar, chooseOption, type DiscoveryFilter, type DiscoveryPerson, type EventsDiscoveryBarProps } from "./events-discovery-bar";

(globalThis as { React?: typeof React }).React = React;

const noop = () => {};

function filter(key: DiscoveryFilter["key"], over: Partial<DiscoveryFilter> = {}): DiscoveryFilter {
  return {
    key,
    label: key === "when" ? "When" : key === "what" ? "What" : key === "far" ? "How far" : "Cost",
    value: "any",
    defaultValue: "any",
    options: [
      { id: "any", label: "Any", hint: "No limit", count: 7 },
      { id: "other", label: "Other" },
      { id: "range", label: "Pick dates" },
    ],
    onSelect: noop,
    ...over,
  };
}

const p = (id: string, name: string): DiscoveryPerson => ({ id, name, tone: "sky" });

function render(over: Partial<EventsDiscoveryBarProps> = {}): string {
  const props: EventsDiscoveryBarProps = {
    search: "",
    onSearch: noop,
    people: [p("a", "Ann")],
    personId: null,
    onPerson: noop,
    filters: [filter("when"), filter("what"), filter("far"), filter("cost")],
    range: null,
    onRange: noop,
    shown: 3,
    total: 9,
    onClear: noop,
    topics: [{ id: null, label: "All topics" }, { id: "music", label: "Music" }],
    topic: "music",
    onTopic: noop,
    ...over,
  };
  return renderToStaticMarkup(React.createElement(EventsDiscoveryBar, props));
}

const pill = (html: string, key: string) => html.match(new RegExp(`<button[^>]*data-testid="events-pill-${key}"[^>]*>`))?.[0] ?? "";

describe("EventsDiscoveryBar", () => {
  it("renders search and the For group only with 2+ people", () => {
    const one = render();
    expect(one).toContain('type="search"');
    expect(one).toContain("Search events, places, organizers");
    expect(one).toContain('class="sr-only">Search events<');
    expect(one).not.toContain('aria-label="Who is it for"');
    const three = render({ people: [p("a", "Ann"), p("b", "Bo"), p("c", "Cy")], personId: "b" });
    expect(three).toContain('role="group" aria-label="Who is it for"');
    expect(three).toContain("Everyone");
    expect((three.match(/aria-pressed="true"[^>]*>[^]*?Bo</) ?? []).length).toBe(1);
  });

  it("shows pill value, aria-expanded and the highlight on non-default", () => {
    const html = render({ filters: [filter("when"), filter("cost", { value: "other" })] });
    expect(pill(html, "when")).toContain('aria-expanded="false"');
    expect(html).toContain(">Any<");
    expect(pill(html, "when")).not.toContain("bg-[#f7ddd0]");
    expect(pill(html, "cost")).toContain("bg-[#f7ddd0]");
    expect(html).toContain(">Other<");
    expect(html).toContain("3 of 9 events");
    expect(html).toContain("Clear all");
  });

  it("initialOpen renders the panel with pressed current option and hints", () => {
    const html = render({ initialOpen: "what" });
    expect(pill(html, "what")).toContain('aria-expanded="true"');
    expect(html).toContain('data-testid="events-panel-what"');
    expect(html).toMatch(/aria-pressed="true"[^>]*><span[^>]*>Any · 7/);
    expect(html).toContain("No limit");
    expect(html).not.toContain('type="date"');
  });

  it("when=range keeps date inputs open", () => {
    const html = render({ initialOpen: "when", filters: [filter("when", { value: "range" })] });
    expect(html.match(/type="date"/g)?.length).toBe(2);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Apply/);
  });

  it("chooseOption: When range only picks the range", () => {
    expect(chooseOption("when", "range")).toEqual({ select: false, pickRange: true });
    expect(chooseOption("when", "today")).toEqual({ select: true, pickRange: false });
    expect(chooseOption("cost", "range")).toEqual({ select: true, pickRange: false });
  });

  it("initialPickingRange shows inputs while the pill keeps the old value", () => {
    const when = filter("when", { options: [{ id: "any", label: "Any day" }, { id: "range", label: "Pick dates…" }] });
    const html = render({ initialOpen: "when", initialPickingRange: true, filters: [when] });
    expect(html.match(/type="date"/g)?.length).toBe(2);
    expect(html).toMatch(/data-testid="events-pill-when"[^>]*>[^]*?>Any day</);
    expect(html).toMatch(/aria-pressed="false"[^>]*><span[^>]*>Pick dates…/);
  });

  it("topics are aria-pressed, buttons are min-h-11, nav hides scrollbar", () => {
    const html = render({ initialOpen: "when", filters: [filter("when", { value: "range" })], people: [p("a", "Ann"), p("b", "Bo")] });
    expect(html).toMatch(/aria-pressed="true"[^>]*>Music</);
    expect(html).toMatch(/aria-pressed="false"[^>]*>All topics</);
    const buttons = html.match(/<button[^>]*>/g) ?? [];
    expect(buttons.length).toBeGreaterThan(10);
    for (const b of buttons) expect(b).toMatch(/class="[^"]*\bmin-h-11\b/);
    expect(html.match(/<nav[^>]*>/)?.[0]).toContain("[scrollbar-width:none]");
    expect(html).toContain('aria-label="Topics"');
  });
});
