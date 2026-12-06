import { Link } from "wouter";
import { LINE, MUTED, SERIF, SURFACE, ToneChip } from "@/components/person/satchel";
import { InterestedToggle } from "@/components/events/events-interested-toggle";
import { CATEGORY_META, dateKeyInZone, formatCost, formatWhere, type EventItem } from "@/lib/events";
import { cn } from "@/lib/utils";

export type AgendaGroup = { date: string; label: string; items: EventItem[] };

function clockInZone(iso: string, tz: string): string {
  try {
    return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz });
  } catch {
    return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
  }
}

/** Time range on the group's day (the matching occurrence when there is one), or "All day". */
export function agendaTime(item: EventItem, date: string): string {
  const { schedule } = item.event;
  if (schedule.allDay) return "All day";
  const tz = schedule.timezone;
  const occ = schedule.occurrences.find((o) => dateKeyInZone(o.start, tz) === date);
  const start = occ?.start ?? schedule.start;
  const end = occ ? occ.end : schedule.end;
  if (dateKeyInZone(start, tz) !== date) return "All day";
  const from = clockInZone(start, tz);
  return end && dateKeyInZone(end, tz) === date ? `${from} – ${clockInZone(end, tz)}` : from;
}

function AgendaRow({ item, date }: { item: EventItem; date: string }) {
  const { event } = item;
  const cat = CATEGORY_META[event.category];
  const place = formatWhere(event.location);
  return (
    <li
      className={cn("flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[14px] border px-3 py-2.5", SURFACE, LINE)}
      data-testid={`events-agenda-row-${item.eventId}`}
    >
      <span className="basis-[140px] text-sm font-semibold text-[#1a1612] dark:text-foreground">
        {agendaTime(item, date)}
      </span>
      <div className="min-w-0 flex-1">
        <Link
          href={`/${encodeURIComponent(item.eventId)}`}
          className={cn(
            "flex min-h-11 items-center text-base font-semibold text-[#1a1612] underline-offset-2 hover:underline dark:text-foreground",
            event.status === "cancelled" && "line-through",
          )}
        >
          {event.title}
        </Link>
        <div className={cn("text-sm", MUTED)}>
          {[place, formatCost(event.cost)].filter(Boolean).join(" · ")}
        </div>
      </div>
      <ToneChip tone={cat.tone}>{cat.label}</ToneChip>
      <InterestedToggle item={item} compact />
    </li>
  );
}

/** One list grouped by date: serif date heading with a count, compact rows below. */
export function EventsAgenda({ groups, onOpenDay }: { groups: AgendaGroup[]; onOpenDay: (date: string) => void }) {
  if (groups.length === 0) return null;
  return (
    <div className="space-y-5" data-testid="events-agenda">
      {groups.map((group) => (
        <section key={group.date} className="space-y-2" data-testid={`events-day-${group.date}`}>
          <h2
            className={cn(
              SERIF,
              "flex items-baseline gap-3 border-b pb-1 text-xl font-bold text-[#1a1612] dark:text-foreground",
              LINE,
            )}
          >
            <Link
              href={`/day/${group.date}`}
              onClick={() => onOpenDay(group.date)}
              className="inline-flex min-h-11 items-center underline-offset-2 hover:underline"
              data-testid={`events-day-link-${group.date}`}
            >
              {group.label}
            </Link>
            <span className={cn("font-sans text-[13px] font-normal", MUTED)}>
              {group.items.length} {group.items.length === 1 ? "event" : "events"}
            </span>
          </h2>
          <ul className="space-y-2">
            {group.items.map((item) => (
              <AgendaRow key={item.eventId} item={item} date={group.date} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
