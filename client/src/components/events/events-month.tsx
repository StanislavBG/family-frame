import { useMemo } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { DOW_TONES, LINE, SATCHEL_TONES, SERIF, SURFACE } from "@/components/person/satchel";
import { useToday } from "@/hooks/use-today";
import { eventDayEntries, monthCellItems, type EventItem } from "@/lib/events";
import { buildMonthCells, WEEKDAY_SHORT as WEEKDAY } from "@/lib/person-day";
import { cn } from "@/lib/utils";

interface EventsMonthProps {
  items: EventItem[];
  /** Any YYYY-MM-DD (or YYYY-MM) inside the month to show. */
  monthIso: string;
  /** Called with the first day (YYYY-MM-01) of the newly selected month. */
  onMonthChange: (monthIso: string) => void;
  weekStartsMonday: boolean;
  /** Selected day (YYYY-MM-DD); filled ink in the grid. */
  selectedDate: string;
  /** Called when an in-month day is tapped. */
  onOpenDay: (iso: string) => void;
  /** Overrides today's date (tests). */
  todayIso?: string;
  /** When set, cells for days it rejects show no count or previews. */
  isDayShown?: (iso: string) => boolean;
}

function parseMonth(monthIso: string): { year: number; month: number } {
  const [y, m] = monthIso.split("-").map(Number);
  return { year: y, month: m - 1 };
}

function monthKey(year: number, month: number): string {
  const d = new Date(Date.UTC(year, month, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

function dayLabel(iso: string, count: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const text = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
  return `${text}, ${count} ${count === 1 ? "event" : "events"}`;
}

export function EventsMonth({
  items,
  monthIso,
  onMonthChange,
  weekStartsMonday,
  selectedDate,
  onOpenDay,
  todayIso: todayProp,
  isDayShown,
}: EventsMonthProps) {
  const today = useToday();
  const todayIso = todayProp ?? today;
  const { year, month } = parseMonth(monthIso);
  const cells = buildMonthCells(year, month, weekStartsMonday);

  const days = useMemo(() => {
    const map = new Map<string, ReturnType<typeof eventDayEntries<EventItem>>>();
    for (const c of cells) {
      map.set(
        c.iso,
        !isDayShown || isDayShown(c.iso) ? eventDayEntries(items, c.iso) : { sessions: [], open: [] },
      );
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, monthIso, weekStartsMonday, isDayShown]);

  const headers = weekStartsMonday ? [1, 2, 3, 4, 5, 6, 0] : [0, 1, 2, 3, 4, 5, 6];
  const navButton = "flex h-11 w-11 items-center justify-center rounded-full border";
  const title = new Date(Date.UTC(year, month, 1)).toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

  return (
    <section className={cn("rounded-3xl border p-4", SURFACE, LINE)} data-testid="events-month">
      <header className="mb-3 flex items-center justify-between gap-2">
        <button
          type="button"
          className={cn(navButton, SURFACE, LINE)}
          onClick={() => onMonthChange(monthKey(year, month - 1))}
          aria-label="Previous month"
          data-testid="events-month-prev"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
        <h2 className={cn(SERIF, "text-2xl font-bold")} data-testid="events-month-title">
          {title}
        </h2>
        <button
          type="button"
          className={cn(navButton, SURFACE, LINE)}
          onClick={() => onMonthChange(monthKey(year, month + 1))}
          aria-label="Next month"
          data-testid="events-month-next"
        >
          <ChevronRight className="h-5 w-5" />
        </button>
      </header>
      <div className="grid grid-cols-7 gap-1.5" aria-label="Month">
        {headers.map((dow) => (
          <div key={dow} className={cn("px-2 pb-1 text-sm font-bold", SATCHEL_TONES[DOW_TONES[dow]].fg)}>
            {WEEKDAY[dow]}
          </div>
        ))}
        {cells.map((c) => {
          const day = Number(c.iso.slice(8));
          if (!c.inMonth) {
            return (
              <div
                key={c.iso}
                className="min-h-[104px] rounded-xl border border-transparent p-2 opacity-40"
                aria-hidden
                data-testid={`events-month-cell-${c.iso}`}
              >
                <span className={cn(SERIF, "text-lg font-bold")}>{day}</span>
              </div>
            );
          }
          const list = monthCellItems(days.get(c.iso) ?? { sessions: [], open: [] });
          const n = list.length;
          const isToday = c.iso === todayIso;
          const isSelected = c.iso === selectedDate;
          const isPast = c.iso < todayIso;
          return (
            <button
              key={c.iso}
              type="button"
              className={cn(
                "flex min-h-[104px] min-w-0 flex-col items-stretch gap-1 rounded-xl border p-2 text-left",
                isSelected
                  ? "border-[#1a1612] bg-[#1a1612] text-[#fffaf0] dark:border-foreground dark:bg-foreground dark:text-background"
                  : isToday
                    ? "border-2 border-[#1a1612] dark:border-foreground"
                    : LINE,
                isPast && !isSelected && "opacity-60",
              )}
              onClick={() => onOpenDay(c.iso)}
              aria-current={isToday ? "date" : undefined}
              aria-pressed={isSelected}
              aria-label={dayLabel(c.iso, n)}
              data-past={isPast || undefined}
              data-testid={`events-month-cell-${c.iso}`}
            >
              <span className={cn(SERIF, "text-lg font-bold leading-none")}>{day}</span>
              {n > 0 && (
                <span className="text-xs font-semibold" data-testid={`events-month-count-${c.iso}`}>
                  {n} {n === 1 ? "event" : "events"}
                </span>
              )}
              {list.slice(0, 2).map(({ item }) => (
                <span
                  key={item.eventId}
                  className={cn(
                    "truncate rounded-md px-1.5 py-0.5 text-xs font-semibold",
                    isSelected
                      ? "bg-white/20 text-[#fffaf0] dark:bg-background/15 dark:text-background"
                      : cn(SATCHEL_TONES.clay.bg, SATCHEL_TONES.clay.fg),
                  )}
                  data-testid={`events-month-preview-${item.eventId}`}
                >
                  {item.event.title}
                </span>
              ))}
            </button>
          );
        })}
      </div>
    </section>
  );
}
