import { LINE, MUTED, SERIF, SURFACE } from "@/components/person/satchel";
import { FILTER_LABELS, type ResponseFilter } from "@/lib/events-filters";
import { cn } from "@/lib/utils";

export type EventsView = "agenda" | "month" | "day";

const INK = "text-[#1a1612] dark:text-foreground";
const VIEWS: { id: EventsView; label: string }[] = [
  { id: "agenda", label: "Agenda" },
  { id: "month", label: "Month" },
  { id: "day", label: "Day" },
];

export function EventsHeader({
  city,
  counts,
  view,
  onView,
}: {
  city?: string;
  counts?: { new: number; going: number; changed: number };
  view: EventsView;
  onView: (v: EventsView) => void;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className={cn(SERIF, "text-3xl font-bold", INK)}>Events near me</h1>
        {counts && (
          <p className={cn("text-[15px]", MUTED)} data-testid="events-counts">
            {city ? `${city} · ` : ""}
            <span className={cn("font-semibold", INK)}>{counts.new}</span> new ·{" "}
            <span className={cn("font-semibold", INK)}>{counts.going}</span> going ·{" "}
            <span className={cn("font-semibold", INK)}>{counts.changed}</span> changed
          </p>
        )}
      </div>
      <div role="group" aria-label="View" className="flex rounded-full bg-[#ece6da] p-1 dark:bg-muted">
        {VIEWS.map((v) => {
          const sel = view === v.id;
          return (
            <button
              key={v.id}
              type="button"
              aria-pressed={sel}
              data-testid={`events-view-${v.id}`}
              onClick={() => onView(v.id)}
              className={cn("h-11 rounded-full px-4 text-sm", INK, sel && cn(SURFACE, "font-semibold shadow-sm"))}
            >
              {v.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function EventsShowTabs({
  value,
  counts,
  onChange,
}: {
  value: ResponseFilter;
  counts: Record<ResponseFilter, number>;
  onChange: (v: ResponseFilter) => void;
}) {
  return (
    <div role="tablist" aria-label="Show" className={cn(LINE, "flex gap-1 overflow-x-auto border-b")}>
      {FILTER_LABELS.response.map((o) => {
        const sel = value === o.id;
        return (
          <button
            key={o.id}
            type="button"
            role="tab"
            aria-selected={sel}
            data-testid={`events-show-${o.id}`}
            onClick={() => onChange(o.id)}
            className={cn(
              "-mb-px inline-flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap px-3 text-sm",
              INK,
              sel ? "border-b-[3px] border-[#a83818] font-bold dark:border-[#e07a52]" : "border-b-[3px] border-transparent",
            )}
          >
            {o.label}
            <span className="rounded-full bg-[#ece6da] px-2 text-xs font-semibold dark:bg-muted">{counts[o.id]}</span>
          </button>
        );
      })}
    </div>
  );
}
