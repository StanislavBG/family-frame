import { useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { LINE, MUTED, PAGE, SATCHEL_TONES, SURFACE, type SatchelTone } from "@/components/person/satchel";

export interface DiscoveryOption {
  id: string;
  label: string;
  hint?: string;
  count?: number;
}

export interface DiscoveryFilter {
  key: "when" | "what" | "far" | "cost";
  label: string;
  value: string;
  defaultValue: string;
  options: DiscoveryOption[];
  onSelect: (id: string) => void;
}

export interface DiscoveryPerson {
  id: string;
  name: string;
  tone: SatchelTone;
}

export interface EventsDiscoveryBarProps {
  search: string;
  onSearch: (q: string) => void;
  people: DiscoveryPerson[];
  personId: string | null;
  onPerson: (id: string | null) => void;
  filters: DiscoveryFilter[];
  range: { from: string; to: string } | null;
  onRange: (r: { from: string; to: string }) => void;
  shown: number;
  total: number;
  onClear: () => void;
  topics: { id: string | null; label: string }[];
  topic: string | null;
  onTopic: (id: string | null) => void;
  initialOpen?: DiscoveryFilter["key"];
  /** Render the From/To inputs as if Pick dates was pressed (SSR tests). */
  initialPickingRange?: boolean;
}

/** What an option click does: When 'range' only opens the date inputs; Apply changes the filter. */
export function chooseOption(filterKey: DiscoveryFilter["key"], optionId: string): { select: boolean; pickRange: boolean } {
  return filterKey === "when" && optionId === "range" ? { select: false, pickRange: true } : { select: true, pickRange: false };
}

const INK = "text-[#1a1612] dark:text-foreground";
const PILL = "inline-flex min-h-11 h-11 items-center gap-2 rounded-full border px-4 text-sm";
const HIGHLIGHT = cn(SATCHEL_TONES.clay.bg, SATCHEL_TONES.clay.fg, "border-[#a83818]/30 dark:border-[#e07a52]/40");
const PLAIN = cn(SURFACE, LINE, INK);
const SELECTED = "border-[#1a1612] bg-[#1a1612] text-[#fffaf0] dark:border-foreground dark:bg-foreground dark:text-background";

export function EventsDiscoveryBar(props: EventsDiscoveryBarProps) {
  const { search, onSearch, people, personId, onPerson, filters, range, onRange, shown, total, onClear, topics, topic, onTopic } = props;
  const [open, setOpen] = useState<DiscoveryFilter["key"] | null>(props.initialOpen ?? null);
  const [pickingRange, setPickingRange] = useState(props.initialPickingRange ?? false);
  const [from, setFrom] = useState(range?.from ?? "");
  const [to, setTo] = useState(range?.to ?? "");
  const openFilter = filters.find((f) => f.key === open) ?? null;
  const rangeValid = from !== "" && to !== "" && from <= to;

  return (
    <div className={cn(SURFACE, LINE, "flex flex-col gap-3 rounded-[20px] border p-3.5 shadow-sm")} data-testid="events-discovery-bar">
      <div className="flex flex-wrap items-center gap-3">
        <label className={cn(PAGE, LINE, "flex h-12 min-w-[240px] flex-1 items-center gap-2 rounded-full border px-4")}>
          <Search aria-hidden="true" className={cn("h-5 w-5 shrink-0", MUTED)} />
          <span className="sr-only">Search events</span>
          <input
            type="search"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            placeholder="Search events, places, organizers"
            className={cn("h-full w-full bg-transparent text-base outline-none placeholder:text-[#5d5648] dark:placeholder:text-muted-foreground", INK)}
          />
        </label>
        {people.length >= 2 && (
          <div role="group" aria-label="Who is it for" className="flex flex-wrap items-center gap-2">
            <span className={cn("text-xs font-semibold uppercase tracking-[.06em]", MUTED)}>For</span>
            {[null, ...people].map((p) => {
              const id = p ? p.id : null;
              const sel = personId === id;
              const tone = SATCHEL_TONES[p ? p.tone : "stone"];
              return (
                <button
                  key={id ?? "everyone"}
                  type="button"
                  aria-pressed={sel}
                  onClick={() => onPerson(id)}
                  className={cn(PILL, "pl-1.5 font-semibold", sel ? SELECTED : PLAIN)}
                >
                  <span aria-hidden="true" className={cn("flex h-[30px] w-[30px] items-center justify-center rounded-full text-xs font-bold", tone.bg, tone.fg)}>
                    {p ? p.name.charAt(0).toUpperCase() : "All"}
                  </span>
                  {p ? p.name : "Everyone"}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {filters.map((f) => {
          const isOpen = open === f.key;
          const current = f.options.find((o) => o.id === f.value);
          const hl = isOpen || f.value !== f.defaultValue;
          return (
            <button
              key={f.key}
              type="button"
              aria-expanded={isOpen}
              data-testid={`events-pill-${f.key}`}
              onClick={() => {
                setPickingRange(false);
                setOpen(isOpen ? null : f.key);
              }}
              className={cn(PILL, hl ? HIGHLIGHT : PLAIN)}
            >
              <span className={cn("text-xs font-semibold uppercase tracking-[.06em]", hl ? SATCHEL_TONES.clay.fg : MUTED)}>{f.label}</span>
              <span className="font-semibold">{current?.label ?? f.value}</span>
              <ChevronDown aria-hidden="true" className="h-4 w-4" />
            </button>
          );
        })}
        <span className={cn("ml-auto text-sm", MUTED)} data-testid="events-count">
          {shown} of {total} events
        </span>
        <button
          type="button"
          onClick={onClear}
          className={cn("inline-flex min-h-11 items-center px-2 text-sm font-semibold", SATCHEL_TONES.clay.fg)}
        >
          Clear all
        </button>
      </div>

      {openFilter && (
        <div className={cn(LINE, "border-t pt-3")} data-testid={`events-panel-${openFilter.key}`}>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-2">
            {openFilter.options.map((o) => {
              const sel = openFilter.value === o.id;
              return (
                <button
                  key={o.id}
                  type="button"
                  aria-pressed={sel}
                  onClick={() => {
                    const c = chooseOption(openFilter.key, o.id);
                    if (c.pickRange) {
                      setPickingRange(true);
                      return;
                    }
                    setPickingRange(false);
                    openFilter.onSelect(o.id);
                    setOpen(null);
                  }}
                  className={cn("flex min-h-11 flex-col items-start rounded-[14px] border p-3 text-left", sel ? HIGHLIGHT : PLAIN)}
                >
                  <span className="text-[15px] font-semibold">
                    {o.label}
                    {o.count !== undefined && ` · ${o.count}`}
                  </span>
                  {o.hint && <span className={cn("text-[13px]", MUTED)}>{o.hint}</span>}
                </button>
              );
            })}
          </div>
          {openFilter.key === "when" && (pickingRange || openFilter.value === "range") && (
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <label className={cn("flex flex-col gap-1 text-sm", MUTED)}>
                From
                <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={cn(PAGE, LINE, INK, "h-11 rounded-xl border px-3")} />
              </label>
              <label className={cn("flex flex-col gap-1 text-sm", MUTED)}>
                To
                <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={cn(PAGE, LINE, INK, "h-11 rounded-xl border px-3")} />
              </label>
              <button
                type="button"
                disabled={!rangeValid}
                onClick={() => {
                  onRange({ from, to });
                  setPickingRange(false);
                  setOpen(null);
                }}
                className="inline-flex min-h-11 items-center rounded-full bg-[#a83818] px-5 text-sm font-semibold text-white disabled:opacity-50 dark:bg-[#e07a52] dark:text-[#1a1612]"
              >
                Apply
              </button>
            </div>
          )}
        </div>
      )}

      <nav aria-label="Topics" className="-mx-1 flex gap-2 overflow-x-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {topics.map((t) => {
          const sel = topic === t.id;
          return (
            <button
              key={t.id ?? "all"}
              type="button"
              aria-pressed={sel}
              onClick={() => onTopic(t.id)}
              className={cn("inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-full border px-4 text-sm font-semibold", sel ? SELECTED : PLAIN)}
            >
              {t.label}
            </button>
          );
        })}
      </nav>
    </div>
  );
}
