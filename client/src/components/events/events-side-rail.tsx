import { useState } from "react";
import { Link } from "wouter";
import { ChevronRight } from "lucide-react";
import type { FfEvent } from "@shared/events";
import { dayWindows } from "@shared/events-visit";
import { LINE, MUTED, PAGE, SATCHEL_TONES, SERIF, SURFACE } from "@/components/person/satchel";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { mapUrl } from "@/lib/event-detail";
import { QUICK_PICKS } from "@/lib/events-filters";
import type { EventItem } from "@/lib/events";
import { cn } from "@/lib/utils";

export interface PlacePin {
  key: string;
  label: string;
  count: number;
  x: number;
  y: number;
  url: string;
}

const MAX_PINS = 30;

/** Groups mapped (non-online, lat+lon) items by venue; x/y are 0-100 percentages of the padded bounding box. */
export function placePins(items: EventItem[]): PlacePin[] {
  const groups = new Map<string, { label: string; count: number; lat: number; lon: number; url: string }>();
  for (const i of items) {
    const loc = i.event.location;
    if (loc.online || typeof loc.lat !== "number" || typeof loc.lon !== "number") continue;
    const key = `${loc.venueName ?? ""}|${loc.city ?? ""}`;
    const g = groups.get(key);
    if (g) g.count++;
    else
      groups.set(key, {
        label: [loc.venueName, loc.city].filter(Boolean).join(", ") || `${loc.lat}, ${loc.lon}`,
        count: 1,
        lat: loc.lat,
        lon: loc.lon,
        url: mapUrl(loc as FfEvent["location"]),
      });
  }
  const list = Array.from(groups.entries())
    .map(([key, g]) => ({ key, ...g }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, MAX_PINS);
  if (list.length === 0) return [];
  const lats = list.map((g) => g.lat);
  const lons = list.map((g) => g.lon);
  const [minLat, maxLat, minLon, maxLon] = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)];
  const scale = (v: number, lo: number, hi: number) => (hi === lo ? 50 : 5 + ((v - lo) / (hi - lo)) * 90);
  return list.map((g) => ({
    key: g.key,
    label: g.label,
    count: g.count,
    url: g.url,
    x: scale(g.lon, minLon, maxLon),
    // North at the top.
    y: 100 - scale(g.lat, minLat, maxLat),
  }));
}

/** Nudges overlapping pins apart along x (9 points per step) so no pin hides another; pure and deterministic. */
export function spreadPins(pins: PlacePin[]): PlacePin[] {
  const clamp = (v: number) => Math.min(95, Math.max(5, v));
  const placed: PlacePin[] = [];
  for (const p of pins) {
    let x = clamp(p.x);
    const y = clamp(p.y);
    let step = 9;
    const hits = () => placed.some((q) => Math.abs(q.x - x) <= 8 && Math.abs(q.y - y) <= 8);
    for (let n = 0; n < pins.length && hits(); n++) {
      if (step > 0 && x + step > 95) step = -9;
      x = clamp(x + step);
    }
    placed.push({ ...p, x, y });
  }
  return placed;
}

const GRID =
  "bg-[linear-gradient(to_right,rgba(93,86,72,0.08)_1px,transparent_1px),linear-gradient(to_bottom,rgba(93,86,72,0.08)_1px,transparent_1px)] dark:bg-[linear-gradient(to_right,rgba(255,250,240,0.08)_1px,transparent_1px),linear-gradient(to_bottom,rgba(255,250,240,0.08)_1px,transparent_1px)] bg-[size:32px_32px]";

export function PlacesSchematic({ pins, size }: { pins: PlacePin[]; size: "card" | "full" }) {
  return (
    <div
      className={cn("relative w-full overflow-hidden rounded-[14px] border", PAGE, LINE, GRID, size === "card" ? "h-[260px]" : "h-[60vh]")}
      data-testid={`events-map-${size}`}
    >
      {spreadPins(pins).map((p) => (
        <a
          key={p.key}
          href={p.url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`${p.label}: ${p.count} events`}
          className="absolute flex min-h-11 min-w-11 -translate-x-1/2 -translate-y-1/2 items-center justify-center"
          style={{ left: `${p.x}%`, top: `${p.y}%` }}
          data-testid="events-map-pin"
        >
          <span
            className={cn(
              "flex h-[30px] w-[30px] items-center justify-center rounded-full border-2 border-[#fffaf0] text-xs font-bold text-white dark:border-card dark:text-[#1a1612]",
              SATCHEL_TONES.clay.solid,
            )}
          >
            {p.count}
          </span>
        </a>
      ))}
    </div>
  );
}

export function PlacesList({ pins }: { pins: PlacePin[] }) {
  return (
    <ul className="space-y-1" data-testid="events-places-list">
      {pins.map((p) => (
        <li key={p.key} className="flex items-center justify-between gap-2 text-base">
          <a href={p.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center underline">
            {p.label}
          </a>
          <span className={MUTED}>{p.count === 1 ? "1 event" : `${p.count} events`}</span>
        </li>
      ))}
    </ul>
  );
}

const CARD = cn("space-y-3 rounded-[18px] border p-4", SURFACE, LINE);
const H2 = cn(SERIF, "text-[19px] font-bold text-[#1a1612] dark:text-foreground");

function MapCard({ items }: { items: EventItem[] }) {
  const [open, setOpen] = useState(false);
  const pins = placePins(items);
  return (
    <section aria-label="Map" className={CARD} data-testid="events-rail-map">
      {pins.length === 0 ? (
        <p className={cn("text-base", MUTED)}>No mapped places for these filters</p>
      ) : (
        <>
          <PlacesSchematic pins={pins} size="card" />
          <ul className="space-y-1 text-base" data-testid="events-map-top">
            {pins.slice(0, 3).map((p) => (
              <li key={p.key}>{`${p.label} · ${p.count}`}</li>
            ))}
          </ul>
          <div className="flex items-center justify-between gap-2">
            <span className={cn("text-sm", MUTED)}>{pins.length === 1 ? "1 place" : `${pins.length} places`}</span>
            <button
              type="button"
              onClick={() => setOpen(true)}
              className={cn("min-h-11 rounded-full border px-4 text-sm font-semibold", LINE)}
              data-testid="events-open-map"
            >
              Open map view
            </button>
          </div>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent className="max-w-3xl">
              <DialogHeader>
                <DialogTitle>Places</DialogTitle>
                <DialogDescription>Each pin opens the place in Google Maps.</DialogDescription>
              </DialogHeader>
              <PlacesSchematic pins={pins} size="full" />
              <PlacesList pins={pins} />
            </DialogContent>
          </Dialog>
        </>
      )}
    </section>
  );
}

function QuickPicksCard({ onQuickPick }: { onQuickPick: (id: string) => void }) {
  return (
    <section aria-labelledby="events-quick-picks" className={CARD} data-testid="events-rail-quick">
      <div>
        <h2 id="events-quick-picks" className={H2}>Quick picks</h2>
        <p className={cn("text-sm", MUTED)}>One tap sets several filters at once.</p>
      </div>
      <div className="space-y-2">
        {QUICK_PICKS.map((q) => (
          <button
            key={q.id}
            type="button"
            onClick={() => onQuickPick(q.id)}
            className={cn("flex min-h-12 w-full items-center justify-between gap-2 rounded-[14px] border px-3 py-2 text-left", PAGE, LINE)}
            data-testid={`events-quick-${q.id}`}
          >
            <span>
              <span className="block text-base font-semibold">{q.name}</span>
              <span className={cn("block text-sm", MUTED)}>{q.hint}</span>
            </span>
            <ChevronRight className="h-5 w-5 shrink-0" aria-hidden />
          </button>
        ))}
      </div>
    </section>
  );
}

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function formatTime(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** Going then Interested items whose next dated day falls in today..today+6. */
export function weekPlans(items: EventItem[], today: string): { item: EventItem; date: string; when: string }[] {
  const end = addDays(today, 6);
  const rows: { item: EventItem; date: string; open: string; when: string; rank: number }[] = [];
  for (const item of items) {
    if (item.withdrawn || (item.response !== "going" && item.response !== "interested")) continue;
    const w = dayWindows(item.event as FfEvent, { from: today, to: end })[0];
    if (!w) continue;
    const weekday = new Date(`${w.date}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
    rows.push({
      item,
      date: w.date,
      open: w.open,
      when: w.hoursKnown ? `${weekday} ${formatTime(w.open)}` : `${weekday} all day`,
      rank: item.response === "going" ? 0 : 1,
    });
  }
  rows.sort((a, b) => a.rank - b.rank || a.date.localeCompare(b.date) || a.open.localeCompare(b.open));
  return rows.map(({ item, date, when }) => ({ item, date, when }));
}

function YourWeekCard({ items, today }: { items: EventItem[]; today: string }) {
  const rows = weekPlans(items, today);
  return (
    <section aria-labelledby="events-your-week" className={CARD} data-testid="events-rail-week">
      <h2 id="events-your-week" className={H2}>Your week</h2>
      {rows.length === 0 ? (
        <p className={cn("text-base", MUTED)}>Nothing planned yet</p>
      ) : (
        <ul className="space-y-2">
          {rows.map(({ item, when }) => {
            const going = item.response === "going";
            return (
              <li key={item.eventId} className="flex items-start gap-2" data-testid={`events-week-${item.eventId}`}>
                <span
                  className={cn(
                    "mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold tracking-wide",
                    going ? "bg-[#1a1612] text-[#fffaf0] dark:bg-foreground dark:text-background" : cn(SATCHEL_TONES.clay.bg, SATCHEL_TONES.clay.fg),
                  )}
                >
                  {going ? "GOING" : "SAVED"}
                </span>
                <span className="min-w-0">
                  <Link href={`/${encodeURIComponent(item.eventId)}`} className="inline-flex min-h-11 items-center font-semibold underline-offset-2 hover:underline">
                    {item.event.title}
                  </Link>
                  <span className={cn("block text-sm", MUTED)}>{when}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function EventsSideRail({
  items,
  allItems,
  today,
  onQuickPick,
}: {
  items: EventItem[];
  allItems: EventItem[];
  today: string;
  onQuickPick: (id: string) => void;
}) {
  return (
    <div className="space-y-4" data-testid="events-side-rail">
      <MapCard items={items} />
      <QuickPicksCard onQuickPick={onQuickPick} />
      <YourWeekCard items={allItems} today={today} />
    </div>
  );
}
