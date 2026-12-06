import { createHash } from "node:crypto";
import {
  EVENTS_LIMITS,
  eventPreferencesSchema,
  feedbackEntrySchema,
  recommendationInputSchema,
  type FeedbackEntry,
  type FfEvent,
  type RecommendationInput,
} from "../../shared/events";
import { aggregatePreferences, type PreferenceSummary } from "../../shared/events-preferences";
import {
  deleteHousehold,
  deleteRecommendation,
  getEvent,
  getEventByFingerprint,
  getOfficialCheck,
  listRejectedEventIds,
  markEventRejected,
  markOfficialChecked,
  listEventsInArea,
  listHouseholds as listLocalHouseholds,
  listPublishedForHousehold,
  listRecommendationsForHousehold,
  lastSearchAt,
  logSearch,
  markHouseholdDiscovered,
  recordRecommendation,
  upsertEvent,
  upsertHousehold,
  startRun,
  finishRun,
  type EventsDb,
} from "./db";
import { nextCheckAt, pushEvent, type DispatchStats } from "./dispatch";
import { CLASS_TAG, isClassTitle, isSignUpActivity } from "../../shared/events-activity";
import { explainBatch } from "./explain";
import { verifyPicks, type VerifyOutcome } from "./verify";
import type { FfClient, FfHousehold, FfState } from "./ff-client";
import { householdProfile } from "../../shared/events-profile";
import {
  areaKey as areaKeyOf,
  estimateDriveMinutes,
  geocodeEventLocation,
  geocodeHousehold,
  haversineKm,
  tripTypeFor,
  type EventGeocode,
  type Geocoder,
} from "./geo";
import { canonicalCity } from "../../shared/events-proximity";
import { withRunId, type HaikuRunner } from "./haiku";
import { hasOfficialSource } from "../../shared/events-sources";
import { createLinkChecker, type LinkResult, type LinkStats } from "./links";

type LinkChecker = ReturnType<typeof createLinkChecker>;
import { isNearDuplicate, mergeDuplicate, normalizeCandidate } from "./normalize";
import { everydayViolation, rankForHousehold, type BusyInterval, type RankLimits } from "./rank";
import { audienceFor, planSearchTasks, runSearchTask, type WindowKey } from "./search";

const DAY_MS = 86_400_000;
const NEVER = "9999-12-31T00:00:00.000Z";
const SEARCH_HORIZON_DAYS = 90;
const OFFICIAL_RECHECK_MS = 7 * DAY_MS;

export interface DiscoverLimits {
  /** Hard cap on search sessions in this run. */
  maxSearches?: number;
  /** Search tasks planned per area. */
  maxTasksPerArea?: number;
  rank?: RankLimits;
  /** Search sessions held back for the official page check (default min(8, maxSearches / 4)). */
  verifyReserve?: number;
}

export interface DiscoverStats {
  households: number;
  purged: number;
  searches: number;
  candidates: number;
  invalidCandidates: number;
  newEvents: number;
  merged: number;
  published: number;
  skipped: number;
  errors: number;
  normalizeRejected: number;
  normalizeRejectReasons: Record<string, number>;
  searchFailures: Record<string, number>;
  skippedByReason: Record<string, number>;
  ranked: number;
  closeToHome: number;
  classes: number;
  /** Unanswered, not-on-calendar recommendations withdrawn because they now break the everyday rules (dry runs: would-be). */
  withdrawnEveryday: number;
  geocodeHits: number;
  geocodeMisses: number;
  linkCheck: LinkStats;
  officialCheck: { confirmed: number; rejected: number; unavailable: number };
  phaseMs: { prepare: number; search: number; rank: number; explain: number; publish: number };
}

export interface DiscoverOptions {
  db: EventsDb;
  ff: Pick<FfClient, "listHouseholds" | "getState" | "putRecommendations" | "recordRun" | "withdraw">;
  runner: HaikuRunner;
  geocoder: Pick<Geocoder, "geocode">;
  now: Date;
  runId: string;
  dryRun?: boolean;
  onlyHouseholdId?: string;
  limits?: DiscoverLimits;
  /** Link checker; created lazily on first use when omitted. */
  links?: Pick<LinkChecker, "check" | "stats">;
  /** Monotonic millisecond clock for phase timings. */
  clock?: () => number;
}

interface Active {
  h: FfHousehold;
  state: FfState;
  areaKey: string;
  lat: number | null;
  lon: number | null;
  feedback: FeedbackEntry[];
  learned: PreferenceSummary;
}

/** Places every household in the group avoids (compared by canonicalCity), using the first household's spelling. */
function commonAvoidPlaces(group: Active[]): string[] {
  const lists = group.map((g) => ({ places: g.state.preferences.everydayAvoidPlaces ?? [], region: g.h.address.region ?? "" }));
  const [head, ...rest] = lists;
  return head.places.filter((p) => {
    const c = canonicalCity(p, head.region);
    return c !== "" && rest.every((l) => l.places.some((q) => canonicalCity(q, l.region) === c));
  });
}

function storedNextCheckAt(db: EventsDb, id: string): string | null {
  const r = db.prepare("SELECT next_check_at FROM events WHERE id = ?").get(id);
  return r?.next_check_at == null ? null : String(r.next_check_at);
}

export const addressHashOf = (v: unknown): string => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const hashOf = addressHashOf;
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const bump = (m: Record<string, number>, key: string): void => {
  m[key] = (m[key] ?? 0) + 1;
};
const BAD_LINK = new Set(["dead", "moved", "refused"]);
const isBadLink = (r: LinkResult | undefined): boolean => !!r && BAD_LINK.has(r.status);
const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));

/** Local YYYY-MM-DD of an instant in a household timezone; UTC if missing or invalid. */
function todayFor(now: Date, timezone?: string | null): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone || "UTC" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

function parseFeedback(raw: unknown[]): FeedbackEntry[] {
  const out: FeedbackEntry[] = [];
  for (const r of raw) {
    const p = feedbackEntrySchema.safeParse(r);
    if (p.success) out.push(p.data);
  }
  return out;
}

export async function runDiscover(opts: DiscoverOptions): Promise<DiscoverStats> {
  const { db, ff, geocoder, now, runId, dryRun = false, onlyHouseholdId, limits = {}, clock = () => performance.now() } = opts;
  const runner = withRunId(opts.runner, runId);
  let lazyLinks: Pick<LinkChecker, "check" | "stats"> | undefined = opts.links;
  const links = (): Pick<LinkChecker, "check" | "stats"> => (lazyLinks ??= createLinkChecker());
  const stats: DiscoverStats = {
    households: 0,
    purged: 0,
    searches: 0,
    candidates: 0,
    invalidCandidates: 0,
    newEvents: 0,
    merged: 0,
    published: 0,
    skipped: 0,
    errors: 0,
    normalizeRejected: 0,
    normalizeRejectReasons: {},
    searchFailures: {},
    skippedByReason: {},
    ranked: 0,
    closeToHome: 0,
    classes: 0,
    withdrawnEveryday: 0,
    geocodeHits: 0,
    geocodeMisses: 0,
    linkCheck: { ok: 0, dead: 0, moved: 0, blocked: 0, refused: 0, error: 0 },
    officialCheck: { confirmed: 0, rejected: 0, unavailable: 0 },
    phaseMs: { prepare: 0, search: 0, rank: 0, explain: 0, publish: 0 },
  };
  const phaseRaw = { prepare: 0, search: 0, rank: 0, explain: 0, publish: 0 };
  const runStart = clock();
  const startedAt = now.toISOString();
  startRun(db, "discover", startedAt, runId);

  // 1. Who is still sharing, and purge everyone who is not.
  const listed = await ff.listHouseholds();
  const listedIds = new Set(listed.map((h) => h.householdId));
  const local = new Map(listLocalHouseholds(db).map((r) => [r.id, r]));
  for (const id of Array.from(local.keys())) {
    if (listedIds.has(id)) continue;
    deleteHousehold(db, id);
    local.delete(id);
    stats.purged += 1;
  }

  // 2. Upsert households (geocode only on a changed address) and read their state first.
  const active: Active[] = [];
  for (const h of listed) {
    if (onlyHouseholdId && h.householdId !== onlyHouseholdId) continue;
    stats.households += 1;
    try {
      const addressHash = hashOf(h.address);
      const prev = local.get(h.householdId);
      let lat = prev?.lat ?? null;
      let lon = prev?.lon ?? null;
      if (!prev || prev.addressHash !== addressHash || lat === null || lon === null) {
        const g = await geocodeHousehold(geocoder, h.address);
        lat = g?.lat ?? null;
        lon = g?.lon ?? null;
      }
      const areaKey = areaKeyOf(h.address);
      upsertHousehold(db, {
        id: h.householdId,
        address: h.address,
        addressHash,
        lat,
        lon,
        areaKey,
        profile: { memberAges: h.memberAges, preferences: h.preferences, timezone: h.timezone },
        updatedAt: startedAt,
      });
      const state = await ff.getState(h.householdId);
      if ("notSharing" in state) {
        deleteHousehold(db, h.householdId);
        stats.purged += 1;
        continue;
      }
      const prefs = eventPreferencesSchema.parse(state.preferences);
      const feedback = parseFeedback(state.feedback);
      active.push({
        h,
        state: { ...state, preferences: prefs },
        areaKey,
        lat,
        lon,
        feedback,
        learned: aggregatePreferences(feedback, prefs, { now }),
      });
    } catch (e) {
      stats.errors += 1;
      console.error(`discover: household ${h.householdId} setup failed: ${errMsg(e)}`);
    }
  }

  const searchStart = clock();
  phaseRaw.prepare = searchStart - runStart;

  // 3. Search once per area, then normalize, de-duplicate and store.
  const horizonIso = new Date(now.getTime() + SEARCH_HORIZON_DAYS * DAY_MS).toISOString();
  const maxSearches = limits.maxSearches ?? Infinity;
  const verifyReserve = Math.max(0, limits.verifyReserve ?? Math.min(8, Math.floor(maxSearches / 4)));
  const searchCap = maxSearches - verifyReserve;
  let stopped = false;
  // Only a runner failure (budget-exhausted or rate-limited) switches explain and verify to the refusing runner.
  let runnerFailed = false;
  // Event geocodes for this run by stored event id (nulls cached too); 'full' hits are also stored on the event.
  const eventGeo = new Map<string, EventGeocode | null>();
  const byArea = new Map<string, Active[]>();
  for (const a of active) byArea.set(a.areaKey, [...(byArea.get(a.areaKey) ?? []), a]);

  for (const [areaKey, group] of Array.from(byArea.entries())) {
    if (stopped) break;
    const first = group[0].h.address;
    const area = {
      city: first.city,
      ...(first.region ? { region: first.region } : {}),
      country: first.country,
      radiusKm: Math.max(...group.map((g) => g.state.preferences.maxDistanceKm)),
      avoidPlaces: commonAvoidPlaces(group),
    };
    const known = (): { title: string; date: string }[] => [
      ...listEventsInArea(db, areaKey, startedAt, horizonIso).filter(hasOfficialSource).map((e) => ({ title: e.title, date: e.schedule.start.slice(0, 10) })),
      ...group.flatMap((g) => g.state.recommendations.map((r) => ({ title: r.title, date: r.start.slice(0, 10) }))),
    ];
    const tasks = planSearchTasks({
      areaKey,
      area,
      radiusKm: area.radiusKm,
      households: group.map((g) => ({ preferences: g.state.preferences, learned: g.learned, memberAges: g.h.memberAges })),
      lastSearchAt: (w: WindowKey, c: string) => lastSearchAt(db, areaKey, w, c),
      now,
      maxTasks: limits.maxTasksPerArea,
    });
    const audienceHint = audienceFor(group.flatMap((g) => g.h.memberAgesAhead ?? g.h.memberAges));
    const defaultTimezone = first.timezone ?? group[0].h.timezone ?? "UTC";

    for (const task of tasks) {
      if (stats.searches >= searchCap) {
        stopped = true;
        break;
      }
      stats.searches += 1;
      const res = await runSearchTask(runner, task, area, known(), audienceHint);
      if (!res.ok) {
        bump(stats.searchFailures, res.reason);
        if (res.reason === "rate-limited" || res.reason === "budget-exhausted") {
          stopped = true;
          runnerFailed = true;
          break;
        }
        stats.errors += 1;
        continue;
      }
      logSearch(db, {
        areaKey,
        windowKey: task.windowKey,
        categoryKey: task.categoryKey,
        query: `${task.fromDate}..${task.toDate} ${task.categories.join(",")}`,
        ranAt: now.toISOString(),
        results: res.candidates.length,
        runId,
      });
      stats.candidates += res.candidates.length;
      stats.invalidCandidates += res.invalid;
      const checked = await Promise.all(
        res.candidates.map(async (raw) => {
          try {
            const norm = normalizeCandidate(raw, { now, defaultTimezone });
            if (!norm.ok) return { norm } as const;
            const ev = norm.event;
            const official = ev.sources[0]?.kind === "official" ? ev.sources[0].url : undefined;
            const [off, reg, tix] = await Promise.all([
              official ? links().check(official) : undefined,
              ev.cost.registrationUrl ? links().check(ev.cost.registrationUrl) : undefined,
              ev.cost.ticketUrl ? links().check(ev.cost.ticketUrl) : undefined,
            ]);
            return { norm, off, reg, tix } as const;
          } catch (e) {
            return { error: e } as const;
          }
        }),
      );
      for (const item of checked) {
        try {
          if ("error" in item) throw item.error;
          const { norm } = item;
          if (!norm.ok) {
            stats.normalizeRejected += 1;
            bump(stats.normalizeRejectReasons, norm.reason || "invalid");
            continue;
          }
          const incoming = norm.event;
          if (isBadLink(item.off)) {
            stats.normalizeRejected += 1;
            bump(stats.normalizeRejectReasons, "official source dead");
            continue;
          }
          if (isBadLink(item.reg)) delete incoming.cost.registrationUrl;
          if (isBadLink(item.tix)) {
            delete incoming.cost.ticketUrl;
            incoming.cost.ticketRequired = false;
          }
          if (item.off?.status === "ok") incoming.verification.confidence = 0.8;
          const loc = incoming.location;
          let intakeGeo: EventGeocode | null | undefined;
          if (!loc.online && (loc.lat === undefined || loc.lon === undefined)) {
            // Public event location only; never the household's address.
            try {
              intakeGeo = await geocodeEventLocation(geocoder, loc);
            } catch (e) {
              intakeGeo = null;
              console.error(`discover: event geocode failed: ${errMsg(e)}`);
            }
            if (intakeGeo) {
              stats.geocodeHits += 1;
              if (intakeGeo.level === "full") {
                loc.lat = intakeGeo.lat;
                loc.lon = intakeGeo.lon;
              }
            } else {
              stats.geocodeMisses += 1;
            }
          }
          const existing =
            getEventByFingerprint(db, incoming.fingerprint) ??
            getEvent(db, incoming.id) ??
            listEventsInArea(db, areaKey, startedAt, horizonIso).find((e) => isNearDuplicate(e, incoming));
          if (existing) {
            const merged = mergeDuplicate(existing, incoming);
            upsertEvent(db, merged, areaKey, nextCheckAt(merged, now) ?? NEVER);
            if (intakeGeo !== undefined && (merged.location.lat === undefined || merged.location.lon === undefined)) {
              eventGeo.set(merged.id, intakeGeo);
            }
            stats.merged += 1;
            const isClass = merged.tags.some((t) => t.trim().toLowerCase() === CLASS_TAG);
            if (!dryRun && isClass && JSON.stringify(existing.schedule) !== JSON.stringify(merged.schedule)) {
              // A grown class window must reach the household's copy, or it expires there.
              const sink: DispatchStats = { checked: 0, changed: 0, cancelled: 0, pushed: 0, failed: 0 };
              await pushEvent({ db, runner, ff, now, runId }, merged, sink);
              stats.errors += sink.failed;
            }
          } else {
            upsertEvent(db, incoming, areaKey, nextCheckAt(incoming, now) ?? NEVER);
            if (intakeGeo !== undefined) eventGeo.set(incoming.id, intakeGeo);
            stats.newEvents += 1;
          }
        } catch (e) {
          stats.errors += 1;
          console.error(`discover: candidate failed: ${errMsg(e)}`);
        }
      }
    }
  }

  const rankPhaseStart = clock();
  phaseRaw.search = rankPhaseStart - searchStart;

  // 4. Rank, explain and publish per household, from whatever the repository holds.
  const explainRunner: HaikuRunner = runnerFailed
    ? { run: async () => ({ ok: false, reason: "budget-exhausted", detail: "search stopped" }) }
    : runner;
  const officialOutcomes = new Map<string, VerifyOutcome>();
  for (const a of active) {
    const hhId = a.h.householdId;
    try {
      // Withdraw unanswered, off-calendar recommendations that now break the everyday rules.
      const tripIds = new Set(
        listPublishedForHousehold(db, hhId)
          .filter((r) => Boolean(r.published?.trip))
          .map((r) => r.eventId),
      );
      const homeKnown = a.lat !== null && a.lon !== null;
      const avoidPlaces = a.state.preferences.everydayAvoidPlaces ?? [];
      let revokedEarly = false;
      const persistFullHit = (e: FfEvent, g: EventGeocode): FfEvent => {
        const updated: FfEvent = { ...e, location: { ...e.location, lat: g.lat, lon: g.lon } };
        upsertEvent(db, updated, a.areaKey, storedNextCheckAt(db, e.id) ?? nextCheckAt(updated, now) ?? NEVER);
        return updated;
      };
      for (const r of [...a.state.recommendations]) {
        if ((r.response && r.response !== "new") || r.calendarLinked || r.withdrawn || tripIds.has(r.eventId)) continue;
        const ev = getEvent(db, r.eventId);
        if (!ev) continue;
        if (Date.parse(ev.schedule.end ?? ev.schedule.start) < now.getTime()) continue;
        let distanceKm: number | undefined;
        if (homeKnown && !ev.location.online) {
          let point: { lat: number; lon: number } | null = null;
          if (ev.location.lat !== undefined && ev.location.lon !== undefined) point = { lat: ev.location.lat, lon: ev.location.lon };
          else {
            let g = eventGeo.get(ev.id);
            if (g === undefined) {
              try {
                g = await geocodeEventLocation(geocoder, ev.location);
              } catch (err) {
                g = null;
                console.error(`discover: stored event geocode failed: ${errMsg(err)}`);
              }
              eventGeo.set(ev.id, g);
              if (g?.level === "full") persistFullHit(ev, g);
            }
            point = g ?? null;
          }
          if (point) distanceKm = haversineKm({ lat: a.lat as number, lon: a.lon as number }, point);
        }
        const v = everydayViolation(ev, { distanceKm, maxDistanceKm: a.state.preferences.maxDistanceKm, avoidPlaces, homeKnown });
        if (v !== "avoided place" && v !== "beyond max distance") continue;
        if (dryRun) {
          console.log(`[dry-run] ${hhId}: would withdraw "${ev.title}" (${v})`);
          stats.withdrawnEveryday += 1;
          continue;
        }
        try {
          const res = await ff.withdraw(hhId, r.eventId);
          if ("notSharing" in res) {
            deleteHousehold(db, hhId);
            stats.purged += 1;
            revokedEarly = true;
            break;
          }
          deleteRecommendation(db, hhId, r.eventId);
          a.state.recommendations = a.state.recommendations.filter((x) => x.eventId !== r.eventId);
          stats.withdrawnEveryday += 1;
        } catch (err) {
          stats.errors += 1;
          console.error(`discover: withdraw ${r.eventId} for ${hhId} failed: ${errMsg(err)}`);
        }
      }
      if (revokedEarly) continue;
      const events: FfEvent[] = [];
      const rejectedIds = listRejectedEventIds(db, a.areaKey);
      for (const e of listEventsInArea(db, a.areaKey, startedAt, horizonIso)) {
        if (rejectedIds.has(e.id)) {
          stats.skipped += 1;
          bump(stats.skippedByReason, "official page check failed");
        } else if (hasOfficialSource(e)) events.push(e);
        else {
          stats.skipped += 1;
          bump(stats.skippedByReason, "no official source");
        }
      }
      const distanceKmById: Record<string, number> = {};
      for (let i = 0; i < events.length; i += 1) {
        const e = events[i];
        if (e.location.online) continue;
        if (e.location.lat !== undefined && e.location.lon !== undefined) continue;
        let g = eventGeo.get(e.id);
        if (g === undefined) {
          try {
            g = await geocodeEventLocation(geocoder, e.location);
          } catch (err) {
            g = null;
            console.error(`discover: stored event geocode failed: ${errMsg(err)}`);
          }
          eventGeo.set(e.id, g);
        }
        if (g?.level === "full") {
          events[i] = persistFullHit(e, g);
          continue;
        }
        if (g && a.lat !== null && a.lon !== null) {
          distanceKmById[e.id] = haversineKm({ lat: a.lat, lon: a.lon }, g);
        }
      }
      const knownIds = new Set(a.state.recommendations.map((r) => r.eventId));
      const knownFps = new Set(a.state.recommendations.map((r) => r.fingerprint));
      for (const r of listRecommendationsForHousehold(db, hhId)) {
        knownIds.add(r.eventId);
        const ev = getEvent(db, r.eventId);
        if (ev) knownFps.add(ev.fingerprint);
      }
      const rankStart = clock();
      const ranked = rankForHousehold({
        events,
        household: {
          ...(a.lat !== null && a.lon !== null ? { lat: a.lat, lon: a.lon } : {}),
          place: {
            city: a.h.address.city,
            ...(a.h.address.region ? { region: a.h.address.region } : {}),
            country: a.h.address.country,
          },
          memberAges: a.h.memberAges,
          ...(a.h.memberAgesAhead ? { memberAgesAhead: a.h.memberAgesAhead } : {}),
          ...(a.lat !== null && a.lon !== null ? { distanceKmById } : {}),
          preferences: a.state.preferences,
          learned: a.learned,
        },
        state: { knownEventIds: Array.from(knownIds), knownFingerprints: Array.from(knownFps), busy: a.state.busy as BusyInterval[],
          known: a.state.recommendations
            .filter((r) => !r.withdrawn && r.response !== "not-interested" && r.response !== "dismissed")
            .filter((r) => !(isClassTitle(r.title) && (r.end ?? r.start).slice(0, 10) < todayFor(now, a.h.timezone)))
            .map((r) => ({ title: r.title, start: r.start })),
        },
        now,
        limits: limits.rank,
      });
      stats.skipped += ranked.skipped.length;
      stats.ranked += ranked.picks.length;
      stats.classes += ranked.picks.filter((p) => p.isClass).length;
      stats.closeToHome += ranked.picks.filter((p) => p.closeToHome).length;
      for (const sk of ranked.skipped) bump(stats.skippedByReason, sk.reason.endsWith(" window full") ? "window full" : sk.reason);
      // Sign-up picks must be confirmed on their official page (fail closed).
      const dueCutoff = now.getTime() - OFFICIAL_RECHECK_MS;
      const due = ranked.picks.filter((p) => {
        if (!isSignUpActivity(p.event)) return false;
        const at = getOfficialCheck(db, p.event.id).checkedAt;
        const t = at ? Date.parse(at) : NaN;
        return !(Number.isFinite(t) && t >= dueCutoff);
      });
      const toVerify = due.filter((p) => !officialOutcomes.has(p.event.id)).map((p) => p.event);
      if (toVerify.length > 0) {
        const res = await verifyPicks(explainRunner, links(), toVerify, now);
        for (const [id, o] of Array.from(res.entries())) {
          officialOutcomes.set(id, o);
          stats.officialCheck[o.kind] += 1;
        }
      }
      const dueIds = new Set(due.map((p) => p.event.id));
      const picks: typeof ranked.picks = [];
      for (const p of ranked.picks) {
        if (!dueIds.has(p.event.id)) {
          picks.push(p);
          continue;
        }
        const o = officialOutcomes.get(p.event.id);
        if (o?.kind === "confirmed") {
          upsertEvent(db, o.event, a.areaKey, nextCheckAt(o.event, now) ?? NEVER);
          markOfficialChecked(db, o.event.id, now.toISOString(), o.evidence);
          picks.push({ ...p, event: o.event });
        } else if (o?.kind === "rejected") {
          markEventRejected(db, p.event.id, o.reason, now.toISOString());
          stats.skipped += 1;
          bump(stats.skippedByReason, "official page check failed");
        } else {
          stats.skipped += 1;
          bump(stats.skippedByReason, "official page check unavailable");
        }
      }
      const explainStart = clock();
      phaseRaw.rank += explainStart - rankStart;

      const items: RecommendationInput[] = [];
      if (picks.length > 0) {
        const texts = await explainBatch(
          explainRunner,
          {
            city: a.h.address.city,
            memberAges: a.h.memberAges,
            likedCategories: a.state.preferences.likedCategories,
            preferenceLines: a.learned.lines,
            profileLines: householdProfile(a.h.memberAges).lines,
          },
          picks.map((p) => ({ event: p.event, matchReasons: p.matchReasons, distanceKm: p.distanceKm })),
        );
        for (const p of picks) {
          const t = texts.get(p.event.id);
          if (!t) continue;
          const driveMinutes = p.distanceKm !== undefined ? estimateDriveMinutes(p.distanceKm) : undefined;
          const parsed = recommendationInputSchema.safeParse({
            event: p.event,
            whyForHousehold: t.whyForHousehold,
            ...(t.whyForChildren ? { whyForChildren: t.whyForChildren } : {}),
            highlights: t.highlights,
            tips: t.tips,
            matchScore: clamp01(p.score),
            matchReasons: p.matchReasons.slice(0, 5).map((r) => r.slice(0, 200)),
            ...(p.distanceKm !== undefined ? { distanceKm: p.distanceKm } : {}),
            ...(driveMinutes !== undefined ? { driveMinutes, tripType: tripTypeFor(driveMinutes) ?? "weekend" } : {}),
          });
          if (parsed.success) items.push(parsed.data);
          else stats.errors += 1;
        }
      }

      const publishStart = clock();
      phaseRaw.explain += publishStart - explainStart;
      let published = 0;
      if (dryRun) {
        for (const it of items) console.log(`[dry-run] ${hhId}: would publish "${it.event.title}" (${it.event.schedule.start}) score ${it.matchScore.toFixed(2)}`);
        published = items.length;
      } else {
        let revoked = false;
        for (let i = 0; i < items.length && !revoked; i += EVENTS_LIMITS.maxBatch) {
          const batch = items.slice(i, i + EVENTS_LIMITS.maxBatch);
          const res = await ff.putRecommendations(hhId, { runId, recommendations: batch });
          if ("notSharing" in res) {
            deleteHousehold(db, hhId);
            stats.purged += 1;
            revoked = true;
            break;
          }
          for (const it of batch) {
            recordRecommendation(db, {
              householdId: hhId,
              eventId: it.event.id,
              publishedAt: now.toISOString(),
              publishedHash: hashOf(it),
              published: it,
            });
          }
          published += batch.length;
        }
        if (revoked) {
          phaseRaw.publish += clock() - publishStart;
          continue;
        }
      }
      stats.published += published;
      markHouseholdDiscovered(db, hhId, now.toISOString());

      if (!dryRun) {
        const res = await ff.recordRun(hhId, {
          runId,
          kind: "discover",
          startedAt,
          finishedAt: new Date().toISOString(),
          stats: {
            households: stats.households,
            purged: stats.purged,
            searches: stats.searches,
            candidates: stats.candidates,
            newEvents: stats.newEvents,
            merged: stats.merged,
            published,
            skipped: ranked.skipped.length,
            errors: stats.errors,
          },
        });
        if ("notSharing" in res) {
          deleteHousehold(db, hhId);
          stats.purged += 1;
        }
      }
      phaseRaw.publish += clock() - publishStart;
    } catch (e) {
      stats.errors += 1;
      console.error(`discover: household ${hhId} failed: ${errMsg(e)}`);
    }
  }

  if (lazyLinks) stats.linkCheck = lazyLinks.stats();
  for (const k of Object.keys(phaseRaw) as (keyof typeof phaseRaw)[]) stats.phaseMs[k] = Math.max(0, Math.round(phaseRaw[k]));
  finishRun(db, runId, new Date().toISOString(), stats);
  return stats;
}
