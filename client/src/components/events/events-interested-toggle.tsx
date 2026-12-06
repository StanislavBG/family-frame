import { Link } from "wouter";
import { Star } from "lucide-react";
import { LINE, SATCHEL_TONES, SURFACE } from "@/components/person/satchel";
import { useRespond, type EventItem } from "@/lib/events";
import { cn } from "@/lib/utils";

const ROUND = "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border";
const PILL = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border px-4 text-base font-semibold";
const PRESSED = cn(SATCHEL_TONES.clay.bg, SATCHEL_TONES.clay.fg, "border-transparent");

/** Marks an event Interested; once interested (or going) it links to the event instead. */
export function InterestedToggle({ item, compact = false }: { item: EventItem; compact?: boolean }) {
  const respond = useRespond(item.eventId);
  const id = item.eventId;
  const testId = `events-interested-${id}`;
  const pressed = item.response === "interested" || item.response === "going";

  if (pressed) {
    return (
      <Link
        href={`/${encodeURIComponent(id)}`}
        className={cn(compact ? ROUND : PILL, PRESSED)}
        aria-label="Interested, open event"
        data-testid={testId}
      >
        <Star className="h-4 w-4 fill-current" aria-hidden="true" />
        {!compact && "Interested"}
      </Link>
    );
  }

  return (
    <button
      type="button"
      className={cn(compact ? ROUND : PILL, SURFACE, LINE)}
      aria-pressed="false"
      aria-label={compact ? "Interested" : undefined}
      disabled={respond.isPending}
      onClick={() => respond.mutate({ response: "interested", addToCalendar: false })}
      data-testid={testId}
    >
      <Star className="h-4 w-4" aria-hidden="true" />
      {!compact && "Interested?"}
    </button>
  );
}
