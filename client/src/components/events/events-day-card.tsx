import { Link } from "wouter";
import { MapPin } from "lucide-react";
import { agesInYears, isOngoingClass, needsSignUp, signUpUrl } from "@shared/events-activity";
import { DEFAULT_VISIT_PREFS, suggestVisit, type VisitPrefs } from "@shared/events-visit";
import { LINE, MUTED, SATCHEL_TONES, SERIF, SURFACE, ToneChip } from "@/components/person/satchel";
import { InterestedToggle } from "@/components/events/events-interested-toggle";
import {
  CATEGORY_META,
  formatClock,
  formatClockRange,
  formatCost,
  formatWhere,
  useEventPreferences,
  type DayEntry,
  type EventItem,
} from "@/lib/events";
import { hasMapLocation, mapUrl } from "@/lib/event-detail";
import { cn } from "@/lib/utils";

/** The time line for a day entry: set time, hours, or the class's recurrence text. */
export function dayCardTimeLine(entry: DayEntry<EventItem>, visitPrefs: VisitPrefs): { when: string; visit?: string } {
  const { event } = entry.item;
  const { window } = entry;
  if (window.kind === "session") return { when: formatClockRange(window.open, window.close) };
  if (isOngoingClass(event)) {
    return { when: event.schedule.recurrenceText?.trim() || "See the class website for times" };
  }
  const block = suggestVisit(window, visitPrefs);
  return {
    when: window.hoursKnown ? formatClockRange(window.open, window.close) : "Hours not listed",
    visit: `Suggested visit ${formatClockRange(block.start, block.end)}`,
  };
}

function agesLabel(audience: EventItem["event"]["audience"]): string | null {
  const { ageMin, ageMax } = agesInYears(audience);
  if (ageMin === undefined && ageMax === undefined) return null;
  return `Ages ${ageMin ?? 0}${ageMax !== undefined ? `–${ageMax}` : "+"}`;
}

export function EventsDayCard({ entry }: { entry: DayEntry<EventItem> }) {
  const { item } = entry;
  const { event } = item;
  const { data: prefs } = useEventPreferences();
  const visitPrefs: VisitPrefs = prefs
    ? {
        visitBlockMinutes: prefs.visitBlockMinutes,
        visitEarliest: prefs.visitEarliest,
        visitLatestEnd: prefs.visitLatestEnd,
        preferredTimes: prefs.preferredTimes,
      }
    : DEFAULT_VISIT_PREFS;
  const cat = CATEGORY_META[event.category];
  const km = item.rec.distanceKm;
  const where = formatWhere(event.location);
  const { when, visit } = dayCardTimeLine(entry, visitPrefs);
  const [start, end] = entry.window.kind === "session"
      ? [formatClock(entry.window.open), formatClock(entry.window.close)]
      : [when, undefined];
  const url = needsSignUp(event) ? signUpUrl(event) : undefined;
  const ages = agesLabel(event.audience);
  const venue = event.location.venueName || event.title;
  const id = item.eventId;

  return (
    <article
      className={cn("flex flex-wrap gap-4 rounded-[18px] border px-4.5 py-4", SURFACE, LINE)}
      data-testid={`events-day-card-${id}`}
    >
      <div className="basis-[92px] shrink-0 space-y-1" data-testid={`events-day-card-time-${id}`}>
        <div className="text-base font-bold text-[#1a1612] dark:text-foreground">{start}</div>
        {end && <div className={cn("text-sm", MUTED)}>to {end}</div>}
        {visit && <div className={cn("text-sm", MUTED)}>{visit}</div>}
        {item.response === "new" && (
          <span
            className={cn(
              SATCHEL_TONES.clay.solid,
              "inline-block rounded-full px-2 py-0.5 text-[11px] font-bold tracking-[.06em] text-white dark:text-[#1a1612]",
            )}
            data-testid={`events-day-card-new-${id}`}
          >
            NEW
          </span>
        )}
      </div>
      <div className="min-w-0 flex-1 basis-[240px] space-y-2">
        <Link
          href={`/${encodeURIComponent(id)}`}
          className={cn(
            SERIF,
            "block min-h-11 text-lg font-bold leading-snug text-[#1a1612] dark:text-foreground",
            event.status === "cancelled" && "line-through",
          )}
        >
          {event.title}
        </Link>
        {event.summary && <p className={cn("line-clamp-2 text-base", MUTED)}>{event.summary}</p>}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <ToneChip tone={cat.tone}>{cat.label}</ToneChip>
          {item.closeToHome === true && <ToneChip tone="leaf">Close to home</ToneChip>}
          {item.hasUnseenUpdate && (
            <ToneChip tone="clay" data-testid={`events-day-card-changed-${id}`}>
              Changed
            </ToneChip>
          )}
          {ages && <span className={cn("text-sm", MUTED)}>{ages}</span>}
          <span className={cn("text-sm", MUTED)} data-testid={`events-day-card-cost-${id}`}>
            {formatCost(event.cost)}
          </span>
        </div>
        {(where || km !== undefined) && (
          <p className={cn("text-sm", MUTED)}>
            {where}
            {where && km !== undefined && " · "}
            {km !== undefined && `${km.toFixed(1)} km`}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <InterestedToggle item={item} />
          {url && (
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(
                SATCHEL_TONES.clay.solid,
                "inline-flex h-11 items-center justify-center rounded-full px-4 text-base font-semibold text-white dark:text-[#1a1612]",
              )}
              data-testid={`events-day-card-signup-${id}`}
            >
              Sign up
            </a>
          )}
          {hasMapLocation(event.location) && (
            <a
              href={mapUrl(event.location)}
              target="_blank"
              rel="noopener noreferrer"
              className={cn("inline-flex h-11 w-11 items-center justify-center rounded-full border", SURFACE, LINE)}
              aria-label={`Show ${venue} on map`}
              data-testid={`events-day-card-map-${id}`}
            >
              <MapPin className={cn("h-5 w-5", SATCHEL_TONES.sky.fg)} aria-hidden="true" />
            </a>
          )}
        </div>
      </div>
    </article>
  );
}
