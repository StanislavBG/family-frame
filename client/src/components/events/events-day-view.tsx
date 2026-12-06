import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { LINE, MUTED, SATCHEL_TONES, SERIF, SURFACE, ToneChip } from "@/components/person/satchel";
import { EventsDayCard } from "@/components/events/events-day-card";
import { dayCounts, dayStrip, dayViewSections, formatDayCount } from "@/lib/events-day";
import { tripBadge, type EventItem } from "@/lib/events";
import { addDaysIso, weekdayOfIso } from "@/lib/person-day";
import { cn } from "@/lib/utils";

interface EventsDayViewProps {
  items: EventItem[];
  trips: EventItem[];
  dateIso: string;
  todayIso: string;
  isDayShown?: (iso: string) => boolean;
  onDateChange: (iso: string) => void;
}

const NAV = "flex h-11 w-11 shrink-0 items-center justify-center rounded-full border";
const GRID = "grid gap-2 lg:grid-cols-2";
const H2 = "text-xl font-bold text-[#1a1612] dark:text-foreground";
const INK = "bg-[#1a1612] text-[#fffaf0] dark:bg-foreground dark:text-background";

function utcDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function headingFor(iso: string): string {
  return utcDate(iso).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

function weekdayShort(iso: string): string {
  return utcDate(iso).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
}

function TripCard({ item }: { item: EventItem }) {
  return (
    <Link
      href={`/${encodeURIComponent(item.eventId)}`}
      className={cn("block min-h-16 space-y-1 rounded-2xl border p-3", SURFACE, LINE)}
      data-testid={`events-day-trip-${item.eventId}`}
    >
      <div className={cn(SERIF, "line-clamp-2 text-base font-bold leading-snug text-[#1a1612] dark:text-foreground")}>
        {item.event.title}
      </div>
      <ToneChip tone="leaf">{tripBadge(item)}</ToneChip>
      {item.event.summary && <p className={cn("line-clamp-3 text-sm", MUTED)}>{item.event.summary}</p>}
    </Link>
  );
}

export function EventsDayView({ items, trips, dateIso, todayIso, isDayShown, onDateChange }: EventsDayViewProps) {
  const shown = !isDayShown || isDayShown(dateIso);
  const sections = useMemo(() => (shown ? dayViewSections(items, dateIso) : []), [items, dateIso, shown]);
  // The strip is anchored on the day picked outside it; a tap inside the strip keeps anchor and weekOffset.
  const [anchor, setAnchor] = useState(dateIso);
  const [weekOffset, setWeekOffset] = useState(0);
  const stripTap = useRef<string | null>(null);
  useEffect(() => {
    if (stripTap.current === dateIso) {
      stripTap.current = null;
      return;
    }
    stripTap.current = null;
    setAnchor(dateIso);
    setWeekOffset(0);
  }, [dateIso]);
  const selectedRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const el = selectedRef.current;
    if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [dateIso]);
  const strip = useMemo(
    () => dayStrip(items, anchor, todayIso, weekOffset),
    [items, anchor, todayIso, weekOffset],
  );
  const prevWeekDisabled = addDaysIso(strip[strip.length - 1].iso, -7) < todayIso;
  const counts = useMemo(() => (shown ? dayCounts(items, dateIso) : { events: 0, classes: 0 }), [items, dateIso, shown]);
  const weekday = weekdayOfIso(dateIso);
  const showTrips = shown && (weekday === 0 || weekday === 6) && trips.length > 0;

  return (
    <section className="space-y-4" aria-label="Day view" data-testid="events-day-view">
      <header className="flex items-center justify-between gap-2">
        <button
          type="button"
          className={cn(NAV, SURFACE, LINE)}
          onClick={() => onDateChange(addDaysIso(dateIso, -1))}
          aria-label="Previous day"
          data-testid="events-day-view-prev"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
        <div className="min-w-0 text-center">
          <h2
            className={cn(SERIF, "text-2xl font-bold text-[#1a1612] dark:text-foreground")}
            data-testid="events-day-view-title"
          >
            {headingFor(dateIso)}
          </h2>
          <p className={cn("text-sm", MUTED)} data-testid="events-day-view-count">
            {formatDayCount(counts)}
          </p>
          {dateIso !== todayIso && (
            <button
              type="button"
              className="mt-1 min-h-11 rounded-full border px-4 text-base font-semibold"
              onClick={() => onDateChange(todayIso)}
              data-testid="events-day-view-today"
            >
              Today
            </button>
          )}
        </div>
        <button
          type="button"
          className={cn(NAV, SURFACE, LINE)}
          onClick={() => onDateChange(addDaysIso(dateIso, 1))}
          aria-label="Next day"
          data-testid="events-day-view-next"
        >
          <ChevronRight className="h-5 w-5" />
        </button>
      </header>

      <div className="flex items-center gap-2">
        <button
          type="button"
          className={cn(NAV, SURFACE, LINE, prevWeekDisabled && "opacity-40")}
          aria-label="Previous week"
          aria-disabled={prevWeekDisabled}
          onClick={() => !prevWeekDisabled && setWeekOffset((w) => w - 1)}
          data-testid="events-day-week-prev"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
        <nav className="grid min-w-0 flex-1 grid-cols-[repeat(7,minmax(2.75rem,1fr))] gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" aria-label="Week" data-testid="events-day-strip">
          {strip.map((day) => {
            const selected = day.iso === dateIso;
            return (
              <button
                key={day.iso}
                type="button"
                className={cn(
                  "flex min-h-11 min-w-11 flex-col items-center justify-center gap-0.5 rounded-2xl border px-1 py-1.5",
                  selected ? INK : SURFACE,
                  LINE,
                )}
                ref={selected ? selectedRef : undefined}
                aria-label={`${weekdayShort(day.iso)} ${Number(day.iso.slice(8))}, ${day.count} ${day.count === 1 ? "event" : "events"}`}
                aria-pressed={selected}
                aria-current={selected ? "date" : undefined}
                onClick={() => {
                  stripTap.current = day.iso;
                  onDateChange(day.iso);
                }}
                data-testid={`events-day-strip-${day.iso}`}
              >
                <span className="text-xs font-semibold uppercase">{weekdayShort(day.iso)}</span>
                <span className={cn(SERIF, "text-lg font-bold leading-none")}>{Number(day.iso.slice(8))}</span>
                <span className="flex h-1.5 gap-0.5" aria-hidden="true">
                  {Array.from({ length: day.dots }, (_, i) => (
                    <span key={i} className={cn("h-1.5 w-1.5 rounded-full", selected ? "bg-current" : SATCHEL_TONES.clay.solid)} />
                  ))}
                </span>
                <span className="text-xs">
                  {day.count}
                  <span className="hidden sm:inline"> {day.count === 1 ? "event" : "events"}</span>
                </span>
              </button>
            );
          })}
        </nav>
        <button
          type="button"
          className={cn(NAV, SURFACE, LINE)}
          aria-label="Next week"
          onClick={() => setWeekOffset((w) => w + 1)}
          data-testid="events-day-week-next"
        >
          <ChevronRight className="h-5 w-5" />
        </button>
      </div>

      {counts.events === 0 && counts.classes === 0 && (
        <p className={cn("text-base", MUTED)} data-testid="events-day-view-empty">
          Nothing planned for this day.
        </p>
      )}

      {sections.map((section) => (
        <div key={section.key} className="space-y-1.5" data-testid={`events-day-section-${section.key}`}>
          <div className="flex items-baseline gap-2">
            <h2 className={cn(SERIF, H2)}>{section.title}</h2>
            <span className={cn("text-sm", MUTED)}>
              {section.entries.length} {section.entries.length === 1 ? "event" : "events"}
            </span>
          </div>
          <div className={GRID}>
            {section.entries.map((entry) => (
              <EventsDayCard key={`${entry.item.eventId}-${entry.window.open}`} entry={entry} />
            ))}
          </div>
        </div>
      ))}

      {showTrips && (
        <div className="space-y-1.5" data-testid="events-day-view-trips">
          <h2 className={cn(SERIF, H2)}>Trip ideas for any weekend</h2>
          <div className={GRID}>
            {trips.map((item) => (
              <TripCard key={item.eventId} item={item} />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
