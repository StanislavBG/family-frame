import { isOngoingClass } from "@shared/events-activity";
import { eventDayEntries, type DayEntry, type EventItem } from "./events";
import { addDaysIso, weekdayOfIso } from "./person-day";

export type DaySectionKey = "morning" | "afternoon" | "evening" | "classes" | "open";

export interface DaySection {
  key: DaySectionKey;
  title: string;
  entries: DayEntry<EventItem>[];
}

export interface DayStripDay {
  iso: string;
  count: number;
  isToday: boolean;
  isWeekend: boolean;
  /** Density dots, 1 per 2 events, at most 5. */
  dots: number;
}

const TITLES: Record<DaySectionKey, string> = {
  morning: "Morning",
  afternoon: "Afternoon",
  evening: "Evening",
  classes: "Classes you can sign up for",
  open: "Open all day",
};
const ORDER: DaySectionKey[] = ["morning", "afternoon", "evening", "classes", "open"];
const STRIP_DAYS = 7;

/** Part of day for an HH:MM start: before 12:00, before 17:00, else evening. */
function partOfDay(hhmm: string): "morning" | "afternoon" | "evening" {
  if (hhmm < "12:00") return "morning";
  if (hhmm < "17:00") return "afternoon";
  return "evening";
}

/** A day's events grouped by part of day; empty sections are left out. */
export function dayViewSections(items: EventItem[], dateIso: string): DaySection[] {
  const { sessions, open } = eventDayEntries(items, dateIso);
  const buckets: Record<DaySectionKey, DayEntry<EventItem>[]> = {
    morning: [],
    afternoon: [],
    evening: [],
    classes: [],
    open: [],
  };
  for (const entry of sessions) buckets[partOfDay(entry.window.open)].push(entry);
  for (const entry of open) buckets[isOngoingClass(entry.item.event) ? "classes" : "open"].push(entry);
  return ORDER.filter((key) => buckets[key].length > 0).map((key) => ({
    key,
    title: TITLES[key],
    entries: buckets[key],
  }));
}

export interface DayCounts {
  events: number;
  classes: number;
}

/** Events (sessions and non-class open entries) and ongoing classes for a day, counted apart. */
export function dayCounts(items: EventItem[], dateIso: string): DayCounts {
  const { sessions, open } = eventDayEntries(items, dateIso);
  const events = new Set<string>();
  const classes = new Set<string>();
  for (const { item } of sessions) events.add(item.eventId);
  for (const { item } of open) {
    if (isOngoingClass(item.event)) classes.add(item.eventId);
    else events.add(item.eventId);
  }
  return { events: events.size, classes: classes.size };
}

/** "18 events · 8 classes", "1 event", "0 events · 3 classes". */
export function formatDayCount({ events, classes }: DayCounts): string {
  const e = `${events} ${events === 1 ? "event" : "events"}`;
  if (classes === 0) return e;
  return `${e} · ${classes} ${classes === 1 ? "class" : "classes"}`;
}

/**
 * Seven days to jump across: from today while selected is within it, else from selected;
 * weekOffset (whole weeks) shifts the window by 7 days each.
 */
export function dayStrip(items: EventItem[], selectedIso: string, todayIso: string, weekOffset = 0): DayStripDay[] {
  const inWindow = selectedIso >= todayIso && selectedIso <= addDaysIso(todayIso, STRIP_DAYS - 1);
  const start = addDaysIso(inWindow ? todayIso : selectedIso, STRIP_DAYS * weekOffset);
  const days: DayStripDay[] = [];
  for (let i = 0; i < STRIP_DAYS; i++) {
    const iso = addDaysIso(start, i);
    const weekday = weekdayOfIso(iso);
    const count = dayCounts(items, iso).events;
    days.push({
      iso,
      count,
      isToday: iso === todayIso,
      isWeekend: weekday === 0 || weekday === 6,
      dots: Math.min(5, Math.ceil(count / 2)),
    });
  }
  return days;
}

/** The date for a real YYYY-MM-DD, else null (2026-02-31 is rejected). */
export function parseDayParam(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const d = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw) return null;
  return raw;
}
