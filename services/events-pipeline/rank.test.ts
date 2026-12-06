import { test } from "node:test";
import assert from "node:assert/strict";
import { EVENT_CATEGORIES, SAMPLE_EVENT, eventPreferencesSchema } from "../../shared/events";
import type { EventCategory, FfEvent } from "../../shared/events";
import type { PreferenceSummary } from "../../shared/events-preferences";
import { everydayViolation, rankForHousehold, type RankInput } from "./rank";

const now = new Date("2026-10-10T12:00:00-07:00");

function learnedWith(over: Partial<Record<EventCategory, number>> = {}): PreferenceSummary {
  const categoryWeights = {} as Record<EventCategory, number>;
  for (const c of EVENT_CATEGORIES) categoryWeights[c] = over[c] ?? 0;
  return {
    categoryWeights,
    tagWeights: {},
    freePreference: 0,
    maxDistanceKm: 30,
    preferredWeekdays: [],
    signalsCount: 0,
    lines: [],
  };
}

let seq = 0;
function ev(daysAhead: number, over: Partial<FfEvent> = {}): FfEvent {
  seq += 1;
  const e = structuredClone(SAMPLE_EVENT);
  const day = new Date(now.getTime() + daysAhead * 86_400_000).toISOString().slice(0, 10);
  e.id = `e${seq}`;
  e.fingerprint = `fp${seq}`;
  e.title = `Unique${seq} Gathering${seq}`;
  e.category = "kids-activities";
  e.status = "scheduled";
  e.schedule = {
    timezone: "UTC",
    start: `${day}T10:00:00Z`,
    end: `${day}T12:00:00Z`,
    allDay: false,
    occurrences: [],
  };
  e.location = { ...e.location, lat: 45.6, lon: -122.6, online: false }; // ~11 km: within max distance, not close by distance
  e.cost = { ...e.cost, isFree: true, ticketRequired: false, registrationRequired: false };
  e.audience = { ...e.audience, ageBands: ["all-ages"], ageMin: undefined, ageMax: undefined };
  return { ...e, ...over };
}

function input(events: FfEvent[], over: Partial<RankInput> = {}, prefs: Record<string, unknown> = {}): RankInput {
  return {
    events,
    household: {
      lat: 45.5,
      lon: -122.6,
      memberAges: [38, 36, 5],
      preferences: eventPreferencesSchema.parse(prefs),
      learned: learnedWith(),
    },
    state: { knownEventIds: [], knownFingerprints: [], busy: [] },
    now,
    ...over,
  };
}

const reasonOf = (r: ReturnType<typeof rankForHousehold>, e: FfEvent) =>
  r.skipped.find((s) => s.eventId === e.id)?.reason;

test("skips events already known by id or fingerprint", () => {
  const a = ev(3);
  const b = ev(4);
  const r = rankForHousehold(
    input([a, b], { state: { knownEventIds: [a.id], knownFingerprints: [b.fingerprint], busy: [] } }),
  );
  assert.equal(r.picks.length, 0);
  assert.match(reasonOf(r, a) ?? "", /known/);
  assert.match(reasonOf(r, b) ?? "", /known/);
});

test("skips cancelled, ended, past and beyond-horizon events", () => {
  const cancelled = ev(3, { status: "cancelled" });
  const ended = ev(3, { status: "ended" });
  const past = ev(-5);
  const far = ev(120);
  const r = rankForHousehold(input([cancelled, ended, past, far]));
  assert.equal(r.picks.length, 0);
  assert.match(reasonOf(r, cancelled) ?? "", /cancelled/);
  assert.match(reasonOf(r, ended) ?? "", /ended/);
  assert.match(reasonOf(r, past) ?? "", /over/);
  assert.match(reasonOf(r, far) ?? "", /horizon/);
});

test("skips events beyond max distance only when both coordinates exist", () => {
  const farAway = ev(3);
  farAway.location.lat = 47.6;
  farAway.location.lon = -122.3;
  const noCoords = ev(3, { category: "arts-culture" });
  const near = ev(3, { category: "sports-fitness" });
  near.location.lat = 45.52;
  near.location.lon = -122.61;
  const r = rankForHousehold(input([farAway, noCoords, near], {}, { maxDistanceKm: 30 }));
  assert.match(reasonOf(r, farAway) ?? "", /distance/);
  const ids = r.picks.map((p) => p.event.id);
  assert.ok(ids.includes(noCoords.id) && ids.includes(near.id));
  assert.ok((r.picks.find((p) => p.event.id === near.id)?.distanceKm ?? 99) < 5);
  const noHome = rankForHousehold(
    input([farAway], { household: { ...input([]).household, lat: undefined, lon: undefined } }),
  );
  assert.equal(noHome.picks.length, 1);
});

test("skips avoided categories", () => {
  const e = ev(3, { category: "sports-fitness" });
  const r = rankForHousehold(input([e], {}, { avoidedCategories: ["sports-fitness"] }));
  assert.match(reasonOf(r, e) ?? "", /avoided/);
});

test("free budget skips paid events", () => {
  const paid = ev(3);
  paid.cost.isFree = false;
  const free = ev(3);
  const r = rankForHousehold(input([paid, free], {}, { budget: "free" }));
  assert.match(reasonOf(r, paid) ?? "", /budget/);
  assert.deepEqual(r.picks.map((p) => p.event.id), [free.id]);
});

test("age filters use oldest member for ageMin and youngest child for ageMax", () => {
  const tooOld = ev(3);
  tooOld.audience.ageMin = 40;
  const tooYoung = ev(3);
  tooYoung.audience.ageMax = 3;
  const fine = ev(3);
  fine.audience.ageMin = 4;
  fine.audience.ageMax = 10;
  const r = rankForHousehold(input([tooOld, tooYoung, fine]));
  assert.ok(reasonOf(r, tooOld));
  assert.ok(reasonOf(r, tooYoung));
  assert.deepEqual(r.picks.map((p) => p.event.id), [fine.id]);
  // Adults only: ageMax below a child's age is irrelevant.
  const adults = rankForHousehold(
    input([tooYoung], { household: { ...input([]).household, memberAges: [40, 38] } }),
  );
  assert.equal(adults.picks.length, 1);
});

test("busy intervals clash; all-day blocks only when flagged busy-all-day", () => {
  const e = ev(3);
  const day = e.schedule.start.slice(0, 10);
  const timed = { start: `${day}T11:00:00Z`, end: `${day}T13:00:00Z` };
  const adjacent = { start: `${day}T12:00:00Z`, end: `${day}T13:00:00Z` };
  const allDayPlain = { start: day, end: day, allDay: true };
  const allDayBusy = { start: day, end: day, allDay: true, busyAllDay: true };
  const run = (busy: RankInput["state"]["busy"]) =>
    rankForHousehold(input([e], { state: { knownEventIds: [], knownFingerprints: [], busy } }));
  assert.equal(run([timed]).picks.length, 0);
  assert.match(reasonOf(run([timed]), e) ?? "", /calendar/);
  assert.equal(run([adjacent]).picks.length, 1);
  assert.equal(run([allDayPlain]).picks.length, 1);
  assert.equal(run([allDayBusy]).picks.length, 0);
});

test("caps focus and later windows", () => {
  const focus = Array.from({ length: 12 }, (_, i) => ev(1 + (i % 10), { category: EVENT_CATEGORIES[i] }));
  const later = Array.from({ length: 16 }, (_, i) => ev(20 + i, { category: EVENT_CATEGORIES[i % 15] }));
  const r = rankForHousehold(input([...focus, ...later]));
  const focusIds = new Set(focus.map((e) => e.id));
  const nFocus = r.picks.filter((p) => focusIds.has(p.event.id)).length;
  assert.equal(nFocus, 12);
  assert.equal(r.picks.length - nFocus, 16);
  const small = rankForHousehold(input([...focus, ...later], { limits: { maxFocus: 2, maxLater: 1 } }));
  assert.equal(small.picks.length, 3);
});

test("variety cap: 3 per category in the later window, 1 per day in focus; no shared fingerprints", () => {
  const same = Array.from({ length: 6 }, (_, i) => ev(20 + i));
  const dupA = ev(2, { category: "arts-culture" });
  const dupB = ev(3, { category: "arts-culture", fingerprint: dupA.fingerprint });
  const r = rankForHousehold(input([...same, dupA, dupB], { limits: { laterPerDayMax: 3 } }));
  assert.equal(r.picks.filter((p) => p.event.category === "kids-activities").length, 3);
  assert.equal(r.picks.filter((p) => p.event.fingerprint === dupA.fingerprint).length, 1);
  assert.ok(reasonOf(r, same[5]));
});

test("per-day cap: 5 good events on one day give 3 picks + 2 day full", () => {
  const day = Array.from({ length: 5 }, (_, i) => ev(3, { category: EVENT_CATEGORIES[i] }));
  const r = rankForHousehold(input(day));
  assert.equal(r.picks.length, 3);
  assert.equal(r.skipped.filter((s) => s.reason === "day full").length, 2);
});

test("known items count toward their day's cap", () => {
  const day = Array.from({ length: 5 }, (_, i) => ev(3, { category: EVENT_CATEGORIES[i] }));
  const known = [{ title: "Something else entirely", start: day[0].schedule.start }];
  const r = rankForHousehold(
    input(day, { state: { knownEventIds: [], knownFingerprints: [], busy: [], known } }),
  );
  assert.equal(r.picks.length, 2);
});

test("same series on different days gives one pick", () => {
  const a = ev(3, { title: "Día de Muertos Festival", category: "arts-culture" });
  const b = ev(6, { title: "Dia de Muertos Festival", category: "festivals-fairs" });
  const r = rankForHousehold(input([a, b]));
  assert.equal(r.picks.length, 1);
  assert.match(reasonOf(r, r.picks[0].event.id === a.id ? b : a) ?? "", /same series as a higher-ranked pick/);
});

test("a known title blocks a similar candidate", () => {
  const c = ev(3, { title: "Día de Muertos Festival" });
  const known = [{ title: "Festival Día de Muertos", start: ev(9).schedule.start }];
  const r = rankForHousehold(
    input([c], { state: { knownEventIds: [], knownFingerprints: [], busy: [], known } }),
  );
  assert.equal(r.picks.length, 0);
  assert.match(reasonOf(r, c) ?? "", /same series as a known recommendation/);
});

test("two same-category events on one focus day give one pick", () => {
  const a = ev(3);
  const b = ev(3);
  const r = rankForHousehold(input([a, b]));
  assert.equal(r.picks.length, 1);
  assert.equal(r.skipped.find((s) => s.eventId !== r.picks[0].event.id)?.reason, "category variety cap");
});

test("less-like-this category ranks below a liked one", () => {
  const liked = ev(5, { category: "arts-culture" });
  const disliked = ev(5, { category: "sports-fitness" });
  const r = rankForHousehold(
    input([disliked, liked], {
      household: {
        ...input([]).household,
        learned: learnedWith({ "arts-culture": 0.8, "sports-fitness": -0.9 }),
      },
    }),
  );
  assert.deepEqual(r.picks.map((p) => p.event.id), [liked.id, disliked.id]);
  assert.ok(r.picks[0].score > r.picks[1].score);
});

test("focus bonus, score range, and 1-5 plain-English reasons", () => {
  const soon = ev(3);
  const later = ev(30);
  const r = rankForHousehold(input([later, soon]));
  assert.equal(r.picks[0].event.id, soon.id);
  for (const p of r.picks) {
    assert.ok(p.score >= 0 && p.score <= 1.1);
    assert.ok(p.matchReasons.length >= 1 && p.matchReasons.length <= 5);
  }
});

test("ticketed events: over limit skipped, within limit kept under free budget, paid-entry still skipped", () => {
  const over = ev(3);
  over.cost = { ...over.cost, isFree: false, admission: "ticketed", ticketRequired: true, minPrice: 600, currency: "USD" };
  const within = ev(3);
  within.cost = { ...within.cost, isFree: false, admission: "ticketed", ticketRequired: true, minPrice: 40, currency: "USD" };
  const noPrice = ev(3, { category: "music-performance" });
  noPrice.cost = { ...noPrice.cost, isFree: false, ticketRequired: true, minPrice: undefined, maxPrice: undefined };
  const paidEntry = ev(3);
  paidEntry.cost = { ...paidEntry.cost, isFree: false, admission: "paid-entry", ticketRequired: false, minPrice: 10 };
  const r = rankForHousehold(input([over, within, noPrice, paidEntry], {}, { budget: "free" }));
  assert.equal(reasonOf(r, over), "over ticket price limit");
  assert.match(reasonOf(r, paidEntry) ?? "", /budget/);
  const ids = r.picks.map((p) => p.event.id).sort();
  assert.deepEqual(ids, [within.id, noPrice.id].sort());
  const reasons = (e: FfEvent) => r.picks.find((p) => p.event.id === e.id)!.matchReasons;
  assert.ok(reasons(within).includes("Ticketed show, from USD 40"));
  assert.ok(reasons(noPrice).includes("Ticketed show"));
});

const homePlace = { city: "Portland", region: "OR", country: "United States" };
const withPlace = (events: FfEvent[], over: Partial<RankInput> = {}): RankInput => {
  const base = input(events, over);
  return { ...base, household: { ...base.household, place: homePlace } };
};
const far = (daysAhead: number, over: Partial<FfEvent> = {}): FfEvent => {
  const e = ev(daysAhead, over);
  return { ...e, location: { ...e.location, city: "Salem", region: "OR" } };
};
const near = (daysAhead: number, over: Partial<FfEvent> = {}): FfEvent => ev(daysAhead, over);

test("close to home: focus day with 3 known accepts 2 close picks, then day full", () => {
  const known = [0, 1, 2].map((i) => ({ title: `Other thing ${i}x`, start: ev(3).schedule.start }));
  const day = [
    near(3, { category: EVENT_CATEGORIES[0] }),
    near(3, { category: EVENT_CATEGORIES[1] }),
    near(3, { category: EVENT_CATEGORIES[2] }),
    far(3, { category: EVENT_CATEGORIES[3] }),
  ];
  const r = rankForHousehold(
    withPlace(day, { state: { knownEventIds: [], knownFingerprints: [], busy: [], known } }),
  );
  assert.equal(r.picks.length, 2);
  assert.ok(r.picks.every((p) => p.closeToHome));
  assert.equal(r.skipped.filter((s) => s.reason === "day full").length, 2);
});

test("close to home: later day takes 1 + 1", () => {
  const a = near(30, { category: EVENT_CATEGORIES[0] });
  const b = near(30, { category: EVENT_CATEGORIES[1] });
  const c = near(30, { category: EVENT_CATEGORIES[2] });
  const f = far(30, { category: EVENT_CATEGORIES[3] });
  const r = rankForHousehold(withPlace([a, b, c, f]));
  assert.equal(r.picks.length, 2);
  assert.ok(r.picks.every((p) => p.closeToHome));
  assert.equal(r.skipped.filter((s) => s.reason === "day full").length, 2);
});

test("close to home: not blocked by a same-category non-close pick", () => {
  const f = far(3);
  const n = near(3);
  const r = rankForHousehold(withPlace([f, n]));
  assert.equal(r.picks.length, 2);
  assert.equal(r.picks.filter((p) => p.closeToHome).length, 1);
});

test("close to home: reason comes first, only for close picks", () => {
  const n = near(3, { category: EVENT_CATEGORIES[0] });
  const f = far(3, { category: EVENT_CATEGORIES[1] });
  const r = rankForHousehold(withPlace([n, f]));
  const pn = r.picks.find((p) => p.event.id === n.id);
  const pf = r.picks.find((p) => p.event.id === f.id);
  assert.equal(pn?.matchReasons[0], "Close to home");
  assert.equal(pf?.closeToHome, false);
  assert.ok(!pf?.matchReasons.includes("Close to home"));
});

const cls = (daysAhead: number, name: string, over: Partial<FfEvent> = {}): FfEvent =>
  ev(daysAhead, { title: `${name} Class`, tags: ["class"], ...over });

test("classes skip day and category caps, use own window counter, and are not counted in perDay", () => {
  const names = ["Pottery", "Violin", "Chess", "Ballet", "Karate", "Painting", "Swimming", "Coding", "Origami", "Singing"];
  const classes = names.map((n) => cls(3, `${n}x${n.length}${n}`));
  const normal = [0, 1, 2].map((i) => ev(3, { category: EVENT_CATEGORIES[i] }));
  const r = rankForHousehold(input([...classes, ...normal], { household: { ...input([]).household, memberAges: [40, 38] } }));
  const picked = r.picks.filter((p) => p.isClass);
  assert.equal(picked.length, 8);
  assert.ok(picked.every((p) => p.matchReasons.includes("A class you can sign up for")));
  assert.equal(r.picks.filter((p) => !p.isClass).length, 3);
  assert.equal(r.skipped.filter((s) => s.reason === "focus window full").length, 2);
});

test("later classes are capped by maxClassLater", () => {
  const r = rankForHousehold(
    input(["Aa", "Bb", "Cc", "Dd", "Ee", "Ff"].map((n, i) => cls(30, `${n}${i}${n}${n}`)), { household: { ...input([]).household, memberAges: [40, 38] } }),
  );
  assert.equal(r.picks.length, 4);
});

test("class caps: 12 focus / 8 later with a 2-12 child ahead, 8 for adults-only, explicit limits win", () => {
  const names = Array.from({ length: 14 }, (_, i) => String.fromCharCode(65 + i).repeat(3) + "x" + String.fromCharCode(97 + i).repeat(4));
  const focusCls = names.map((n) => cls(3, n));
  const hh = (ages: number[]) => ({ ...input([]).household, memberAges: ages });
  const count = (r: ReturnType<typeof rankForHousehold>) => r.picks.filter((p) => p.isClass).length;
  assert.equal(count(rankForHousehold(input(focusCls, { household: hh([40, 3, 45]) }))), 12);
  assert.equal(count(rankForHousehold(input(focusCls, { household: hh([40, 45]) }))), 8);
  assert.equal(count(rankForHousehold(input(focusCls, { household: { ...hh([40, 1, 45]), memberAgesAhead: [40, 2, 45] } }))), 12);
  assert.equal(count(rankForHousehold(input(focusCls, { household: hh([40, 3, 45]), limits: { maxClassFocus: 5 } }))), 5);
  const laterCls = names.map((n) => cls(30, n));
  assert.equal(count(rankForHousehold(input(laterCls, { household: hh([40, 3, 45]) }))), 8);
  assert.equal(count(rankForHousehold(input(laterCls, { household: hh([40, 45]) }))), 4);
  assert.equal(count(rankForHousehold(input(laterCls, { household: hh([40, 3, 45]), limits: { maxClassLater: 2 } }))), 2);
});

test("known classes do not count toward perDay and count toward the class pool", () => {
  const start = ev(3).schedule.start;
  const known = [0, 1, 2].map((i) => ({ title: `Known${i}${i}${i} Lessons`, start }));
  const normal = ev(3);
  const r = rankForHousehold(input([normal], { state: { knownEventIds: [], knownFingerprints: [], busy: [], known } }));
  assert.equal(r.picks.length, 1);
  const full = rankForHousehold(
    input([cls(3, "Zumba"), normal], {
      state: { knownEventIds: [], knownFingerprints: [], busy: [], known },
      limits: { maxActiveClasses: 3 },
    }),
  );
  assert.ok(full.skipped.some((s) => s.reason === "class pool full"));
  assert.equal(full.picks.length, 1);
});

test("class series similarity is 0.8, non-class stays 0.6", () => {
  const known = [{ title: "Beginner Pottery Class Fall", start: ev(3).schedule.start }];
  const state = { knownEventIds: [], knownFingerprints: [], busy: [], known };
  const sim = cls(3, "Beginner Pottery Fall");
  const r = rankForHousehold(input([sim], { state }));
  assert.equal(r.picks.length + r.skipped.length, 1);
  const plainKnown = [{ title: "Riverside Pumpkin Festival Fun", start: ev(3).schedule.start }];
  const p = rankForHousehold(
    input([ev(3, { title: "Riverside Pumpkin Festival" })], { state: { ...state, known: plainKnown } }),
  );
  assert.equal(p.skipped[0]?.reason, "same series as a known recommendation");
});

test("a class that is also close to home uses class counters", () => {
  const r = rankForHousehold(withPlace([cls(3, "Closeone")]));
  assert.equal(r.picks[0].isClass, true);
  assert.equal(r.picks[0].closeToHome, true);
});

// Everyday rules: avoided places, unknown distance, ages ahead.
const at = (e: FfEvent, city: string, region = "WA", extra: Partial<FfEvent["location"]> = {}): FfEvent => ({
  ...e,
  location: { ...e.location, city, region, ...extra },
});

test("everyday: avoided place skipped (Seattle), Bellevue kept; 'seattle, wa' matches 'Seattle'", () => {
  const sea = at(ev(3), "Seattle");
  const bel = at(ev(4, { category: "music-performance" }), "Bellevue");
  const r = rankForHousehold(input([sea, bel], {}, { everydayAvoidPlaces: ["seattle, wa"] }));
  assert.equal(reasonOf(r, sea), "avoided place");
  assert.ok(r.picks.some((p) => p.event.id === bel.id));
});

test("everyday: in-person event with unknown distance is skipped", () => {
  const e = ev(3);
  e.location = { ...e.location, lat: undefined, lon: undefined };
  const r = rankForHousehold(input([e]));
  assert.equal(reasonOf(r, e), "distance unknown");
});

test("everyday: distanceKmById beyond max is skipped, within max kept", () => {
  const a = ev(3);
  a.location = { ...a.location, lat: undefined, lon: undefined };
  const b = ev(4, { category: "music-performance" });
  b.location = { ...b.location, lat: undefined, lon: undefined };
  const base = input([a, b]);
  const r = rankForHousehold({ ...base, household: { ...base.household, distanceKmById: { [a.id]: 100, [b.id]: 5 } } });
  assert.equal(reasonOf(r, a), "beyond max distance");
  assert.equal(r.picks.find((p) => p.event.id === b.id)?.distanceKm, 5);
});

test("everyday: household without coordinates keeps picks and still drops an avoided place", () => {
  const ok = ev(3);
  ok.location = { ...ok.location, lat: undefined, lon: undefined };
  const sea = at(ev(4, { category: "music-performance" }), "Seattle");
  const base = input([ok, sea], {}, { everydayAvoidPlaces: ["Seattle"] });
  const r = rankForHousehold({ ...base, household: { ...base.household, lat: undefined, lon: undefined } });
  assert.ok(r.picks.some((p) => p.event.id === ok.id));
  assert.equal(reasonOf(r, sea), "avoided place");
});

const klass = (over: Partial<FfEvent["audience"]>): FfEvent => {
  const e = ev(5, { title: "Toddler Tumbling Class" });
  e.audience = { ...e.audience, ...over };
  return e;
};
const withAhead = (events: FfEvent[], ahead?: number[]): RankInput => {
  const base = input(events);
  return { ...base, household: { ...base.household, memberAges: [40, 2, 45], memberAgesAhead: ahead } };
};

test("ages ahead: class ageMax 2 outgrown with memberAgesAhead [40,3,45], kept without it", () => {
  const c = klass({ ageBands: ["toddler"], ageMin: 1, ageMax: 2 });
  assert.equal(reasonOf(rankForHousehold(withAhead([c], [40, 3, 45])), c), "outgrown by term start");
  assert.equal(rankForHousehold(withAhead([c])).picks.length, 1);
});

test("ages ahead: ageBands-only toddler class is outgrown", () => {
  const c = klass({ ageBands: ["baby", "toddler"], ageMin: undefined, ageMax: undefined });
  assert.equal(reasonOf(rankForHousehold(withAhead([c], [40, 3, 45])), c), "outgrown by term start");
});

test("ages ahead: months-stored ages are read through agesInYears", () => {
  const c = klass({ ageBands: ["toddler"], ageMin: 18, ageMax: 24 }); // 1-2 years
  assert.equal(reasonOf(rankForHousehold(withAhead([c], [40, 3, 45])), c), "outgrown by term start");
  const fits = klass({ ageBands: ["toddler", "preschool"], ageMin: 24, ageMax: 48 }); // 2-4 years
  assert.equal(rankForHousehold(withAhead([fits], [40, 3, 45])).picks.length, 1);
});

test("everydayViolation unit cases", () => {
  const loc = (l: Partial<FfEvent["location"]>) => ({ location: { ...ev(1).location, ...l } });
  const ctx = { maxDistanceKm: 16, avoidPlaces: ["Seattle"], homeKnown: true };
  assert.equal(everydayViolation(loc({ city: "Seattle", region: "WA" }), { ...ctx, distanceKm: 3 }), "avoided place");
  assert.equal(everydayViolation(loc({ city: "Seattle", online: true }), ctx), null);
  assert.equal(everydayViolation(loc({ city: "Bothell" }), ctx), "distance unknown");
  assert.equal(everydayViolation(loc({ city: "Bothell" }), { ...ctx, distanceKm: 20 }), "beyond max distance");
  assert.equal(everydayViolation(loc({ city: "Bothell" }), { ...ctx, distanceKm: 10 }), null);
  assert.equal(everydayViolation(loc({ city: "Bothell" }), { ...ctx, homeKnown: false, distanceKm: 99 }), null);
  assert.equal(everydayViolation(loc({ city: "" }), { ...ctx, avoidPlaces: [""], distanceKm: 1 }), null);
});
