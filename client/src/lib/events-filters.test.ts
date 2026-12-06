import { describe, expect, it } from "vitest";
import { SAMPLE_EVENT } from "@shared/events";
import {
  DEFAULT_BROWSE,
  DEFAULT_FILTERS,
  FILTER_LABELS,
  activeFilterCount,
  dayAllowed,
  isTripKind,
  kindCounts,
  matchesSearch,
  responseCounts,
  applyQuickPick,
  whenHint,
  matchesFilters,
  parseBrowse,
  topicOptions,
} from "./events-filters";
import type { EventItem } from "./events";

const TODAY = "2026-10-28"; // Wednesday
const ctx = { today: TODAY, ages: [] as number[] };

const mk = (id: string, over: { start?: string; event?: object; rec?: object; response?: string; closeToHome?: boolean } = {}): EventItem =>
  ({
    eventId: id,
    event: {
      ...SAMPLE_EVENT,
      schedule: { timezone: "UTC", start: over.start ?? "2026-10-28T10:00:00Z", allDay: false, occurrences: [] },
      title: "Story time",
      tags: [],
      cost: { isFree: false, ticketRequired: false, registrationRequired: false },
      audience: { ageBands: ["all-ages"] },
      category: "kids-activities",
      ...over.event,
    },
    rec: { ...(over.rec ?? {}) },
    response: over.response ?? "new",
    closeToHome: over.closeToHome,
    withdrawn: false,
  }) as unknown as EventItem;

describe("labels", () => {
  it("are exact", () => {
    const l = (k: keyof typeof FILTER_LABELS) => FILTER_LABELS[k].map((x) => x.label);
    expect(l("response")).toEqual(["All open", "New", "Interested", "Going", "Not for us"]);
    expect(l("when")).toEqual(["Any day", "Today", "This weekend", "Next 7 days", "Sat & Sun", "Pick dates…"]);
    expect(l("kind")).toEqual(["Everything", "Classes & sign-ups", "Half-day outings", "Day trips", "Weekend getaways"]);
    expect(l("distance")).toEqual(["Any distance", "Close to home", "Nearby"]);
    expect(l("cost")).toEqual(["Any price", "Free", "Paid / Ticketed"]);
  });
});

describe("dayAllowed", () => {
  it("Sat & Sun allows only weekend days", () => {
    const ok = dayAllowed("weekends", TODAY);
    expect(ok("2026-10-31")).toBe(true);
    expect(ok("2026-11-01")).toBe(true);
    expect(ok("2026-10-30")).toBe(false);
  });
  it("This weekend on a weekday is the coming Sat and Sun", () => {
    const ok = dayAllowed("this-weekend", TODAY);
    expect([ok("2026-10-30"), ok("2026-10-31"), ok("2026-11-01"), ok("2026-11-07")]).toEqual([false, true, true, false]);
  });
  it("This weekend on Saturday is today and Sunday", () => {
    const ok = dayAllowed("this-weekend", "2026-10-31");
    expect([ok("2026-10-30"), ok("2026-10-31"), ok("2026-11-01"), ok("2026-11-07")]).toEqual([false, true, true, false]);
  });
  it("This weekend on Sunday is today only", () => {
    const ok = dayAllowed("this-weekend", "2026-11-01");
    expect([ok("2026-10-31"), ok("2026-11-01"), ok("2026-11-07")]).toEqual([false, true, false]);
  });
});

describe("matchesFilters", () => {
  const f = (over: Partial<typeof DEFAULT_FILTERS>) => ({ ...DEFAULT_FILTERS, ...over });
  const sat = mk("sat", { start: "2026-10-31T10:00:00Z" });
  const wed = mk("wed");
  const trip = mk("trip", { rec: { trip: { type: "weekend" }, tripType: "weekend" } });
  const dayTrip = mk("dt", { rec: { trip: { type: "day-trip" }, tripType: "day-trip" } });

  it("Show", () => {
    expect(matchesFilters(mk("a", { response: "going" }), f({ response: "going" }), ctx)).toBe(true);
    expect(matchesFilters(mk("a", { response: "not-interested" }), f({}), ctx)).toBe(false);
    expect(matchesFilters(mk("a", { response: "dismissed" }), f({ response: "hidden" }), ctx)).toBe(true);
    expect(matchesFilters(mk("a", { response: "new" }), f({ response: "going" }), ctx)).toBe(false);
  });
  it("When uses day windows; trips pass", () => {
    expect(matchesFilters(sat, f({ when: "weekends" }), ctx)).toBe(true);
    expect(matchesFilters(wed, f({ when: "weekends" }), ctx)).toBe(false);
    expect(matchesFilters(wed, f({ when: "this-weekend" }), ctx)).toBe(false);
    expect(matchesFilters(sat, f({ when: "this-weekend" }), ctx)).toBe(true);
    expect(matchesFilters(trip, f({ when: "this-weekend" }), ctx)).toBe(true);
    const multi = mk("m", { start: "2026-10-27T10:00:00Z", event: { schedule: { timezone: "UTC", start: "2026-10-27", end: "2026-11-02", allDay: true, occurrences: [] } } });
    expect(matchesFilters(multi, f({ when: "weekends" }), ctx)).toBe(true);
  });
  it("What", () => {
    const cls = mk("c", { event: { title: "Swim lessons" } });
    expect(matchesFilters(cls, f({ kind: "classes" }), ctx)).toBe(true);
    expect(matchesFilters(wed, f({ kind: "classes" }), ctx)).toBe(false);
    expect(matchesFilters(trip, f({ kind: "weekend" }), ctx)).toBe(true);
    expect(matchesFilters(dayTrip, f({ kind: "weekend" }), ctx)).toBe(false);
    expect(matchesFilters(dayTrip, f({ kind: "day-trip" }), ctx)).toBe(true);
    expect(matchesFilters(wed, f({ kind: "day-trip" }), ctx)).toBe(false);
  });
  it("How far", () => {
    expect(matchesFilters(mk("a", { closeToHome: true }), f({ distance: "close" }), ctx)).toBe(true);
    expect(matchesFilters(wed, f({ distance: "close" }), ctx)).toBe(false);
    expect(matchesFilters(wed, f({ distance: "local" }), ctx)).toBe(true);
    expect(matchesFilters(mk("a", { rec: { tripType: "day-trip" } }), f({ distance: "local" }), ctx)).toBe(false);
  });
  it("Cost", () => {
    const free = mk("f", { event: { cost: { isFree: true, ticketRequired: false, registrationRequired: false } } });
    expect(matchesFilters(free, f({ cost: "free" }), ctx)).toBe(true);
    expect(matchesFilters(wed, f({ cost: "free" }), ctx)).toBe(false);
    expect(matchesFilters(wed, f({ cost: "paid" }), ctx)).toBe(true);
    expect(matchesFilters(free, f({ cost: "paid" }), ctx)).toBe(false);
  });
  it("Who uses ages, and is ignored without ages", () => {
    const adults = mk("ad", { event: { audience: { ageBands: ["adult"] } } });
    expect(matchesFilters(adults, f({ people: ["kid"] }), { today: TODAY, ages: [4] })).toBe(false);
    expect(matchesFilters(wed, f({ people: ["kid"] }), { today: TODAY, ages: [4] })).toBe(true);
    expect(matchesFilters(adults, f({ people: ["x"] }), ctx)).toBe(true);
  });
  it("Topic", () => {
    expect(matchesFilters(wed, f({ category: "kids-activities" }), ctx)).toBe(true);
    expect(matchesFilters(wed, f({ category: "other" }), ctx)).toBe(false);
  });
});

describe("kindCounts / topicOptions / activeFilterCount", () => {
  it("counts upcoming items honouring other groups", () => {
    const items = [
      mk("c1", { event: { title: "Art class" } }),
      mk("c2", { event: { title: "Art class" }, response: "not-interested" }),
      mk("old", { start: "2026-01-01T10:00:00Z", event: { title: "Art class" } }),
      mk("dt", { rec: { trip: { type: "day-trip" }, tripType: "day-trip" } }),
      mk("wk", { rec: { trip: { type: "weekend" }, tripType: "weekend" } }),
      mk("hd", { rec: { trip: { type: "half-day" }, tripType: "half-day" } }),
      mk("hd2", { rec: { trip: {}, tripType: "half-day" } }),
    ];
    expect(kindCounts(items, DEFAULT_FILTERS, ctx)).toEqual({ classes: 1, "half-day": 2, "day-trip": 1, weekend: 1 });
    expect(kindCounts(items, { ...DEFAULT_FILTERS, response: "hidden" }, ctx)).toEqual({ classes: 1, "half-day": 0, "day-trip": 0, weekend: 0 });
    expect(matchesFilters(items[5], { ...DEFAULT_FILTERS, kind: "half-day" }, ctx)).toBe(true);
    expect(matchesFilters(items[3], { ...DEFAULT_FILTERS, kind: "half-day" }, ctx)).toBe(false);
  });
  it("isTripKind and parseBrowse accept half-day", () => {
    expect(isTripKind("half-day")).toBe(true);
    expect(isTripKind("day-trip")).toBe(true);
    expect(isTripKind("weekend")).toBe(true);
    expect(isTripKind("classes")).toBe(false);
    expect(isTripKind("all")).toBe(false);
    expect(parseBrowse({ filters: { kind: "half-day" } }).filters.kind).toBe("half-day");
    expect(parseBrowse({ filters: { kind: "bogus" } }).filters.kind).toBe("all");
  });
  it("orders topics with other last", () => {
    const items = [
      mk("a", { event: { category: "other" } }),
      mk("b", { event: { category: "museums-learning" } }),
      mk("c", { event: { category: "parks-outdoors" } }),
    ];
    expect(topicOptions(items)).toEqual(["parks-outdoors", "museums-learning", "other"]);
  });
  it("counts changed groups", () => {
    expect(activeFilterCount(DEFAULT_FILTERS)).toBe(0);
    expect(activeFilterCount({ ...DEFAULT_FILTERS, when: "weekends", people: ["a", "b"] })).toBe(2);
  });
});

describe("parseBrowse", () => {
  it("returns defaults for junk", () => {
    expect(parseBrowse(null)).toEqual(DEFAULT_BROWSE);
    expect(parseBrowse("x")).toEqual(DEFAULT_BROWSE);
    expect(parseBrowse(42)).toEqual(DEFAULT_BROWSE);
  });
  it("rejects unknown values field by field and drops bad dates", () => {
    const b = parseBrowse({
      view: "month",
      filters: { response: "going", when: "nope", kind: 5, distance: "close", cost: {}, category: "zzz", people: ["a", 3, "a", ""] },
      selectedDate: "2026-02-31",
      month: "2026-10-01",
      lastDay: "tomorrow",
    });
    expect(b.view).toBe("month");
    expect(b.filters).toEqual({ ...DEFAULT_FILTERS, response: "going", distance: "close", people: ["a"] });
    expect(b.selectedDate).toBeNull();
    expect(b.month).toBe("2026-10-01");
    expect(b.lastDay).toBeNull();
  });
  it("keeps a valid category", () => {
    expect(parseBrowse({ filters: { category: "other" } }).filters.category).toBe("other");
    expect(parseBrowse({ filters: { category: "arts-culture" } }).filters.category).toBe("arts-culture");
  });
});

describe("browse model v2", () => {
  const SAT = "2026-12-05";
  const SUN = "2026-12-06";
  it("Today allows only today (Saturday and Sunday)", () => {
    expect([SAT, SUN].map(dayAllowed("today", SAT))).toEqual([true, false]);
    expect(["2026-12-05", SUN].map(dayAllowed("today", SUN))).toEqual([false, true]);
  });
  it("This weekend on Saturday is Sat+Sun, on Sunday only Sunday", () => {
    expect([SAT, SUN, "2026-12-07"].map(dayAllowed("this-weekend", SAT))).toEqual([true, true, false]);
    expect([SAT, SUN, "2026-12-07"].map(dayAllowed("this-weekend", SUN))).toEqual([false, true, false]);
  });
  it("Next 7 days is today..today+6", () => {
    const ok = dayAllowed("next-7", SAT);
    expect(["2026-12-04", SAT, "2026-12-11", "2026-12-12"].map(ok)).toEqual([false, true, true, false]);
  });
  it("Pick dates is inclusive; null range allows all", () => {
    const ok = dayAllowed("range", SAT, { from: "2026-12-08", to: "2026-12-12" });
    expect(["2026-12-07", "2026-12-08", "2026-12-12", "2026-12-13"].map(ok)).toEqual([false, true, true, false]);
    expect(dayAllowed("range", SAT, null)("2027-01-01")).toBe(true);
  });
  it("parseBrowse rejects bad ranges and falls back to any", () => {
    const p = (range: unknown) => parseBrowse({ filters: { when: "range", range } }).filters;
    expect(p({ from: "2026-02-30", to: "2026-03-01" })).toMatchObject({ when: "any", range: null });
    expect(p({ from: "2026-12-12", to: "2026-12-08" })).toMatchObject({ when: "any", range: null });
    expect(p({ from: "2026-12-08", to: "2026-12-12" })).toMatchObject({ when: "range", range: { from: "2026-12-08", to: "2026-12-12" } });
    expect(parseBrowse({ filters: { when: "today" } }).filters).toMatchObject({ search: "", range: null, when: "today" });
    expect(parseBrowse({ filters: { search: `  ${"x".repeat(200)} ` } }).filters.search).toHaveLength(100);
  });
  it("a past or far range matches no dated events but keeps trip ideas", () => {
    const past = parseBrowse({ filters: { when: "range", range: { from: "2025-01-01", to: "2025-01-31" } } }).filters;
    expect(past.when).toBe("range");
    expect(matchesFilters(mk("a"), past, ctx)).toBe(false);
    const far = { ...past, range: { from: "2027-12-01", to: "2027-12-31" } };
    expect(matchesFilters(mk("a"), far, ctx)).toBe(false);
    const trip = mk("t", { rec: { trip: { type: "day-trip" } } });
    expect(matchesFilters(trip, past, ctx)).toBe(true);
  });
  it("search is accent-insensitive, multi-token, and counted", () => {
    const item = mk("s", { event: { title: "Café Story time", location: { ...SAMPLE_EVENT.location, venueName: "Main Library", city: "Zürich" } } });
    expect(matchesSearch(item, "cafe zurich")).toBe(true);
    expect(matchesSearch(item, "CAFÉ library")).toBe(true);
    expect(matchesSearch(item, "cafe paris")).toBe(false);
    expect(matchesSearch(item, "   ")).toBe(true);
    expect(matchesFilters(item, { ...DEFAULT_FILTERS, search: "zuri" }, ctx)).toBe(true);
    expect(matchesFilters(item, { ...DEFAULT_FILTERS, search: "nope" }, ctx)).toBe(false);
    expect(activeFilterCount({ ...DEFAULT_FILTERS, search: "x" })).toBe(1);
  });
  it("responseCounts ignores the response filter but honours others", () => {
    const items = [mk("a", { response: "new" }), mk("b", { response: "going" }), mk("c", { response: "dismissed" }), mk("d", { response: "interested", event: { title: "Other" } })];
    const counts = responseCounts(items, { ...DEFAULT_FILTERS, response: "going", search: "story" }, ctx);
    expect(counts).toEqual({ active: 2, new: 1, interested: 0, going: 1, hidden: 1 });
  });
  it("applyQuickPick merges patches; unknown id is a no-op", () => {
    expect(applyQuickPick(DEFAULT_FILTERS, "free-weekend")).toMatchObject({ when: "this-weekend", cost: "free" });
    expect(applyQuickPick(DEFAULT_FILTERS, "close-today")).toMatchObject({ when: "today", distance: "close" });
    expect(applyQuickPick(DEFAULT_FILTERS, "classes")).toMatchObject({ kind: "classes" });
    expect(applyQuickPick(DEFAULT_FILTERS, "little-ones")).toMatchObject({ category: "baby-toddler" });
    expect(applyQuickPick(DEFAULT_FILTERS, "nope")).toBe(DEFAULT_FILTERS);
  });
  it("whenHint covers every case", () => {
    expect(whenHint("today", SAT, null)).toBe("Sat, Dec 5");
    expect(whenHint("this-weekend", SAT, null)).toBe("Sat Dec 5 and Sun Dec 6");
    expect(whenHint("this-weekend", "2026-12-02", null)).toBe("Sat Dec 5 and Sun Dec 6");
    expect(whenHint("this-weekend", SUN, null)).toBe("Sun Dec 6");
    expect(whenHint("next-7", SAT, null)).toBe("Through Fri, Dec 11");
    expect(whenHint("weekends", SAT, null)).toBe("Every Saturday and Sunday");
    expect(whenHint("any", SAT, null)).toBe("Everything coming up");
    expect(whenHint("range", SAT, null)).toBe("Choose a range on a calendar");
    expect(whenHint("range", SAT, { from: "2026-12-08", to: "2026-12-12" })).toBe("Dec 8 – Dec 12");
  });
});
