import { useMutation, useQuery } from "@tanstack/react-query";
import type {
  EventCategory,
  EventPreferences,
  EventStatus,
  FeedbackEntry,
  FfEvent,
  HouseholdResponse,
  PatchPlan,
  PostFeedback,
  PostResponse,
  Trip,
  TripType,
} from "@shared/events";
import { dayWindows, type DayWindow } from "@shared/events-visit";
import type { SatchelTone } from "@/components/person/satchel";
import { apiRequest, queryClient } from "./queryClient";
import { queryKeys } from "./api";

export interface EventsStatus {
  sharingEnabled: boolean;
  addressComplete: boolean;
  lastPublishedAt: string | null;
  counts: { new: number; going: number; interested: number; changed: number };
}

export interface EventRecExplanation {
  whyForHousehold: string;
  whyForChildren?: string;
  highlights: string[];
  tips: string[];
  matchScore: number;
  matchReasons: string[];
  distanceKm?: number;
  travelMinutes?: number;
  tripType?: TripType;
  driveMinutes?: number;
  trip?: Trip;
}

export interface EventItem {
  eventId: string;
  event: FfEvent;
  rec: EventRecExplanation;
  response: HouseholdResponse;
  feedback?: { relevance?: string; sentiment?: string; steer?: string };
  calendar?: { calendarEventId: string; visibility: "Shared" | "Private" };
  plan?: { occurrenceStart?: string; notes?: string; people?: string[]; visit?: { start: string; end: string } };
  hasUnseenUpdate: boolean;
  withdrawn: boolean;
  recommendedAt: string;
  /** Within CLOSE_TO_HOME_MILES of home or in the household's city; older servers omit it. */
  closeToHome?: boolean;
}

export interface EventItemsParams {
  from?: string;
  to?: string;
  includeHidden?: boolean;
}

export type TimeFormat = "12h" | "24h";

export interface DayEntry<T> {
  item: T;
  window: DayWindow;
}

/** Events with a set-time session on `dateIso`, and events open across that day. */
export function eventDayEntries<T extends { event: FfEvent }>(
  items: T[],
  dateIso: string,
): { sessions: DayEntry<T>[]; open: DayEntry<T>[] } {
  const sessions: DayEntry<T>[] = [];
  const open: DayEntry<T>[] = [];
  for (const item of items) {
    for (const window of dayWindows(item.event, { from: dateIso, to: dateIso })) {
      (window.kind === "session" ? sessions : open).push({ item, window });
    }
  }
  const byTitle = (a: DayEntry<T>, b: DayEntry<T>) => a.item.event.title.localeCompare(b.item.event.title);
  sessions.sort((a, b) =>
    a.window.open === b.window.open ? byTitle(a, b) : a.window.open < b.window.open ? -1 : 1,
  );
  open.sort(byTitle);
  return { sessions, open };
}

/** Every event of a month-grid day once: set-time sessions first, then open all-day ones. */
export function monthCellItems<T extends { eventId: string }>(day: {
  sessions: DayEntry<T>[];
  open: DayEntry<T>[];
}): { item: T; allDay: boolean }[] {
  const seen = new Set<string>();
  const out: { item: T; allDay: boolean }[] = [];
  const add = (entries: DayEntry<T>[], allDay: boolean) => {
    for (const { item } of entries) {
      if (seen.has(item.eventId)) continue;
      seen.add(item.eventId);
      out.push({ item, allDay });
    }
  };
  add(day.sessions, false);
  add(day.open, true);
  return out;
}

export function formatClock(hhmm: string, timeFormat: TimeFormat = "12h"): string {
  if (timeFormat === "24h") return hhmm;
  const [h, m] = hhmm.split(":").map(Number);
  const suffix = h >= 12 ? "PM" : "AM";
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${suffix}`;
}

export function formatClockRange(open: string, close: string, timeFormat: TimeFormat = "12h"): string {
  return `${formatClock(open, timeFormat)} \u2013 ${formatClock(close, timeFormat)}`;
}

function withQuery(path: string, entries: Array<[string, string | number | undefined]>): string {
  const search = new URLSearchParams();
  for (const [key, value] of entries) {
    if (value !== undefined) search.set(key, String(value));
  }
  const qs = search.toString();
  return qs ? `${path}?${qs}` : path;
}

export function buildEventItemsUrl(params: EventItemsParams = {}): string {
  return withQuery("/api/events/items", [
    ["from", params.from],
    ["to", params.to],
    ["include", params.includeHidden ? "all" : undefined],
  ]);
}

const itemUrl = (id: string) => `/api/events/items/${encodeURIComponent(id)}`;

const get = <T>(url: string) => apiRequest<T>("GET", url);

function invalidateEvents(alsoCalendar: boolean) {
  queryClient.invalidateQueries({
    predicate: (q) => typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith("/api/events/"),
  });
  if (alsoCalendar) queryClient.invalidateQueries({ queryKey: queryKeys.calendar.events() });
}

export function useEventsStatus() {
  return useQuery({
    queryKey: queryKeys.events.status(),
    queryFn: () => get<EventsStatus>("/api/events/status"),
  });
}

export function useEventItems(params: EventItemsParams = {}) {
  return useQuery({
    queryKey: queryKeys.events.items(params),
    queryFn: () => get<EventItem[]>(buildEventItemsUrl(params)),
  });
}

export function useEventItem(id: string) {
  return useQuery({
    queryKey: queryKeys.events.item(id),
    queryFn: () => get<EventItem>(itemUrl(id)),
    enabled: id !== "",
  });
}

export function useRespond(id: string) {
  return useMutation({
    mutationFn: (input: PostResponse) => apiRequest<EventItem>("POST", `${itemUrl(id)}/response`, input),
    onSuccess: () => invalidateEvents(true),
  });
}

export function useSendFeedback(id: string) {
  return useMutation({
    mutationFn: (input: PostFeedback) =>
      apiRequest<{ signal: FeedbackEntry }>("POST", `${itemUrl(id)}/feedback`, input),
    onSuccess: () => invalidateEvents(false),
  });
}

export function useUpdatePlan(id: string) {
  return useMutation({
    mutationFn: (input: PatchPlan) => apiRequest<EventItem>("PATCH", `${itemUrl(id)}/plan`, input),
    onSuccess: () => invalidateEvents(true),
  });
}

export function useMarkSeen(id: string) {
  return useMutation({
    mutationFn: () => apiRequest<void>("POST", `${itemUrl(id)}/seen`),
    onSuccess: () => invalidateEvents(false),
  });
}

export function useEventPreferences() {
  return useQuery({
    queryKey: queryKeys.events.preferences(),
    queryFn: () => get<EventPreferences>("/api/events/preferences"),
  });
}

export function useSaveEventPreferences() {
  return useMutation({
    mutationFn: (input: EventPreferences) =>
      apiRequest<EventPreferences>("PUT", "/api/events/preferences", input),
    onSuccess: () => invalidateEvents(false),
  });
}

export function useFeedbackLog() {
  return useQuery({
    queryKey: queryKeys.events.feedback(),
    queryFn: () => get<FeedbackEntry[]>("/api/events/feedback"),
  });
}

export function useDeleteEventData() {
  return useMutation({
    mutationFn: () => apiRequest<void>("DELETE", "/api/events/data"),
    onSuccess: () => invalidateEvents(true),
  });
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

export const CATEGORY_META: Record<EventCategory, { label: string; tone: SatchelTone }> = {
  "parks-outdoors": { label: "Parks & outdoors", tone: "leaf" },
  "nature-animals": { label: "Nature & animals", tone: "leaf" },
  "kids-activities": { label: "Kids activities", tone: "clay" },
  "baby-toddler": { label: "Baby & toddler", tone: "clay" },
  "sports-fitness": { label: "Sports & fitness", tone: "sky" },
  "arts-culture": { label: "Arts & culture", tone: "plum" },
  "music-performance": { label: "Music & performance", tone: "sky" },
  "museums-learning": { label: "Museums & learning", tone: "plum" },
  "festivals-fairs": { label: "Festivals & fairs", tone: "sun" },
  "faith-church": { label: "Faith & church", tone: "stone" },
  "food-markets": { label: "Food & markets", tone: "sun" },
  "community-volunteering": { label: "Community & volunteering", tone: "leaf" },
  "holiday-seasonal": { label: "Holiday & seasonal", tone: "clay" },
  "family-entertainment": { label: "Family entertainment", tone: "sun" },
  other: { label: "Other", tone: "stone" },
};

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function safeZone(tz: string): string | undefined {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return undefined;
  }
}

/** YYYY-MM-DD of an ISO value as seen in the given timezone. */
export function dateKeyInZone(iso: string, tz: string): string {
  if (DATE_ONLY.test(iso)) return iso;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: safeZone(tz),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function dayNumber(dateKey: string): number {
  const [y, m, d] = dateKey.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
}

function addDaysKey(iso: string, n: number): string {
  return new Date((dayNumber(iso) + n) * 86400000).toISOString().slice(0, 10);
}

type ScheduleLike = Pick<FfEvent["schedule"], "timezone" | "start" | "end" | "allDay" | "occurrences">;

function startDates(item: { event: { schedule: ScheduleLike } }): string[] {
  const { schedule } = item.event;
  const starts = schedule.occurrences.length > 0 ? schedule.occurrences.map((o) => o.start) : [schedule.start];
  return starts.map((s) => dateKeyInZone(s, schedule.timezone)).sort();
}

/**
 * The single day each item sits under: its first start on or after today (and
 * allowed, when a filter is given); an ongoing window falls on today or its first
 * allowed day. Items entirely in the past get no date.
 */
export function groupForAgenda<T extends { event: { schedule: ScheduleLike } }>(
  items: T[],
  todayIso: string,
  allowed?: (date: string) => boolean,
): { dates: Map<T, string> } {
  const dates = new Map<T, string>();
  for (const item of items) {
    const { schedule } = item.event;
    const starts = startDates(item);
    const end = schedule.end ? dateKeyInZone(schedule.end, schedule.timezone) : undefined;
    let date: string | undefined;
    if (!allowed) {
      date = starts.find((d) => d >= todayIso);
      if (!date && end && end >= todayIso) date = todayIso;
    } else {
      date = starts.find((d) => d >= todayIso && allowed(d));
      if (!date && end && end >= todayIso) {
        // Ongoing window: walk from today (or its start) to its end, at most 14 days.
        const first = starts[0] && starts[0] > todayIso ? starts[0] : todayIso;
        for (let i = 0; i < 14; i++) {
          const d = addDaysKey(first, i);
          if (d > end) break;
          if (allowed(d)) {
            date = d;
            break;
          }
        }
      }
    }
    if (date) dates.set(item, date);
  }
  return { dates };
}

/**
 * The start/end an agenda row shows on `date`: the occurrence starting that day,
 * else the schedule's own. Null means the row reads "All day" (allDay, or the
 * start falls on another day).
 */
export function agendaSlot(
  schedule: ScheduleLike,
  date: string,
): { start: string; end: string | undefined } | null {
  if (schedule.allDay) return null;
  const tz = schedule.timezone;
  const occ = schedule.occurrences.find((o) => dateKeyInZone(o.start, tz) === date);
  const start = occ?.start ?? schedule.start;
  const end = occ ? occ.end : schedule.end;
  if (dateKeyInZone(start, tz) !== date) return null;
  return { start, end };
}

/** Sort key within a day: -1 for all-day, else minutes since midnight in the event timezone. */
export function agendaSortKey(schedule: ScheduleLike, date: string): number {
  const slot = agendaSlot(schedule, date);
  if (!slot) return -1;
  if (DATE_ONLY.test(slot.start)) return -1;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: safeZone(schedule.timezone),
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(slot.start));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return get("hour") * 60 + get("minute");
}

/**
 * One list grouped by day, ascending from today, with no 14-day cut: each item
 * sits under the single day groupForAgenda assigns it; past items are dropped.
 * Within a day: all-day first, then by start time, ties by title.
 */
export function agendaGroups<T extends { event: { title: string; schedule: ScheduleLike } }>(
  items: T[],
  todayIso: string,
  allowed?: (date: string) => boolean,
): { date: string; items: T[] }[] {
  const { dates } = groupForAgenda(items, todayIso, allowed);
  const byDate = new Map<string, T[]>();
  for (const item of items) {
    const date = dates.get(item);
    if (!date || date < todayIso) continue;
    const list = byDate.get(date);
    if (list) list.push(item);
    else byDate.set(date, [item]);
  }
  return Array.from(byDate.keys())
    .sort()
    .map((date) => {
      const keyed = byDate.get(date)!.map((item) => ({ item, key: agendaSortKey(item.event.schedule, date) }));
      keyed.sort((a, b) => a.key - b.key || a.item.event.title.localeCompare(b.item.event.title));
      return { date, items: keyed.map((k) => k.item) };
    });
}

function formatDay(iso: string, tz: string): string {
  if (DATE_ONLY.test(iso)) {
    const [y, m, d] = iso.split("-").map(Number);
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      weekday: "short",
      month: "short",
      day: "numeric",
    }).format(new Date(Date.UTC(y, m - 1, d)));
  }
  return new Intl.DateTimeFormat("en-US", {
    timeZone: safeZone(tz),
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(new Date(iso));
}

function formatTime(iso: string, tz: string, timeFormat: TimeFormat): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: safeZone(tz),
    hour: timeFormat === "12h" ? "numeric" : "2-digit",
    minute: "2-digit",
    hourCycle: timeFormat === "12h" ? "h12" : "h23",
  }).format(new Date(iso));
}

/** "Sat, Oct 24 · 10:00 AM – 4:00 PM" in the event's timezone, plus "+N more dates". */
export function formatWhen(schedule: ScheduleLike, timeFormat: TimeFormat = "24h"): string {
  const tz = schedule.timezone;
  const more = schedule.occurrences.length - 1;
  const suffix = more > 0 ? ` · +${more} more ${more === 1 ? "date" : "dates"}` : "";
  const startDay = formatDay(schedule.start, tz);
  const endKey = schedule.end ? dateKeyInZone(schedule.end, tz) : undefined;
  const multiDay = endKey !== undefined && endKey !== dateKeyInZone(schedule.start, tz);

  if (schedule.allDay) {
    const range = multiDay && schedule.end ? `${startDay} – ${formatDay(schedule.end, tz)}` : startDay;
    return `${range} · All day${suffix}`;
  }
  const startTime = formatTime(schedule.start, tz, timeFormat);
  let text: string;
  if (!schedule.end) text = `${startDay} · ${startTime}`;
  else if (multiDay) {
    text = `${startDay} ${startTime} – ${formatDay(schedule.end, tz)} ${formatTime(schedule.end, tz, timeFormat)}`;
  } else text = `${startDay} · ${startTime} – ${formatTime(schedule.end, tz, timeFormat)}`;
  return text + suffix;
}

/** "Venue, City" style single line; online events read "Online". */
export function formatWhere(location: FfEvent["location"]): string {
  if (location.online) return location.venueName ? `Online · ${location.venueName}` : "Online";
  return [location.venueName, location.city].filter(Boolean).join(", ");
}

function money(value: number, currency?: string): string {
  const digits = Number.isInteger(value) ? 0 : 2;
  if (!currency) return value.toFixed(digits);
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(value);
  } catch {
    return `${value.toFixed(digits)} ${currency}`;
  }
}

export function formatCost(cost: FfEvent["cost"]): string {
  if (cost.isFree) return "Free";
  if (cost.priceText) return cost.priceText;
  const { minPrice: min, maxPrice: max, currency } = cost;
  if (min !== undefined && max !== undefined) {
    return min === max ? money(min, currency) : `${money(min, currency)} – ${money(max, currency)}`;
  }
  if (min !== undefined) return `From ${money(min, currency)}`;
  if (max !== undefined) return `Up to ${money(max, currency)}`;
  return "See details";
}

type UpdateLike = Pick<FfEvent["updates"][number], "at" | "kind">;

const STATUS_BADGES: Partial<Record<EventStatus, { label: string; tone: SatchelTone }>> = {
  cancelled: { label: "Cancelled", tone: "clay" },
  postponed: { label: "Postponed", tone: "sun" },
  rescheduled: { label: "Rescheduled", tone: "sun" },
  "sold-out": { label: "Sold out", tone: "plum" },
  "moved-online": { label: "Moved online", tone: "sky" },
  tentative: { label: "Tentative", tone: "stone" },
  ended: { label: "Ended", tone: "stone" },
};

const UPDATE_BADGES: Partial<Record<UpdateLike["kind"], { label: string; tone: SatchelTone }>> = {
  "price-changed": { label: "Price changed", tone: "sun" },
  "time-changed": { label: "Time changed", tone: "sun" },
  "venue-changed": { label: "Venue changed", tone: "sun" },
  "details-changed": { label: "Details changed", tone: "sky" },
};

/** Badge for a non-normal status, else for the latest notable update; null when nothing to flag. */
export function statusBadge(
  status: EventStatus,
  updates: readonly UpdateLike[] = [],
): { label: string; tone: SatchelTone } | null {
  const fromStatus = STATUS_BADGES[status];
  if (fromStatus) return fromStatus;
  const latest = [...updates].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  return (latest && UPDATE_BADGES[latest.kind]) || null;
}

export type TripFilter = "all" | "close" | TripType;

/** Day trips and weekends are reusable ideas, not dated events. */
export function isTripIdea(item: { rec: { trip?: unknown } }): boolean {
  return item.rec.trip != null;
}

/** A missing tripType counts as local ("Nearby"). */
export function matchesTripFilter(
  item: { rec: { tripType?: TripType }; closeToHome?: boolean },
  filter: TripFilter,
): boolean {
  if (filter === "all") return true;
  if (filter === "close") return item.closeToHome === true;
  return (item.rec.tripType ?? "local") === filter;
}

/** Shows and concerts: paid entry or ticketed; without an admission kind, anything not free. */
export function isPaidOrTicketed(item: { event: { cost: { isFree: boolean; admission?: string } } }): boolean {
  const { admission, isFree } = item.event.cost;
  if (admission === undefined) return !isFree;
  return admission === "paid-entry" || admission === "ticketed";
}

function formatDrive(minutes: number): string {
  if (minutes < 60) return `about ${Math.round(minutes)} min drive`;
  const total = Math.round(minutes / 15) * 15;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m === 0 ? `about ${h} h drive` : `about ${h} h ${m} min drive`;
}

/** "Day trip \u00b7 about 1 h 15 min drive", "Weekend \u00b7 1 night \u00b7 about 2 h drive"; "" for non-trips. */
export function tripBadge(item: { rec: { trip?: Trip; tripType?: TripType; driveMinutes?: number } }): string {
  const { trip, tripType, driveMinutes } = item.rec;
  const type = trip?.type ?? tripType;
  if (type !== "half-day" && type !== "day-trip" && type !== "weekend") return "";
  const parts = [type === "weekend" ? "Weekend" : type === "half-day" ? "Half-day outing" : "Day trip"];
  if (type === "weekend" && trip) parts.push(`${trip.nights} ${trip.nights === 1 ? "night" : "nights"}`);
  const drive = trip?.driveMinutes ?? driveMinutes;
  if (drive !== undefined) parts.push(formatDrive(drive));
  return parts.join(" \u00b7 ");
}

/** Append a trimmed everyday-avoid place; blank, duplicate (any case), over 80 chars or a 21st entry leave the list unchanged. */
export function addAvoidPlace(list: string[], raw: string): string[] {
  const v = raw.trim();
  if (v === "" || v.length > 80 || list.length >= 20) return list;
  const lower = v.toLowerCase();
  if (list.some((p) => p.toLowerCase() === lower)) return list;
  return [...list, v];
}
