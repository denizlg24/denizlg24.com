import type { EventTeam, SportsEvent } from "@repo/schemas/stream/sports";
import { Play } from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/sports/badge";

function Status({ event }: { event: SportsEvent }) {
  if (event.state === "finished") {
    return (
      <span className="text-sm text-muted">
        {event.scorecard?.status ?? "Ended"}
      </span>
    );
  }
  if (!event.onStream) return null;
  return event.state === "live" ? (
    <span className="flex items-center gap-1.5 text-sm font-bold text-amber">
      <Play className="size-3.5 fill-current" aria-hidden />
      Watch
    </span>
  ) : (
    <span className="text-sm text-paper/70">On Stream</span>
  );
}

function Team({ team, badges }: { team: EventTeam; badges: boolean }) {
  return (
    <span className="flex items-center gap-2">
      {badges ? <Badge src={team.badge} className="size-5" /> : null}
      <span className="min-w-0 flex-1 truncate">{team.name}</span>
      {team.score === null ? null : (
        <span className="font-bold tabular-nums">{team.score}</span>
      )}
    </span>
  );
}

export function EventRow({ event }: { event: SportsEvent }) {
  const { home, away } = event;
  const badges = Boolean(home?.badge || away?.badge);
  return (
    <Link
      href={`/sports/${event.id}`}
      data-nav
      className={`grid min-h-[4.5rem] grid-cols-[3.25rem_minmax(0,1fr)_auto] items-center gap-3 border-t border-hairline py-3 transition-colors hover:bg-paper/5 ${event.state === "finished" ? "text-paper/65" : ""}`}
    >
      <span className="self-start">
        {event.state === "live" ? (
          <span className="flex items-center gap-1 text-[11px] font-bold text-ember tabular-nums">
            <span aria-hidden className="size-2 rounded-full bg-ember" />
            {event.scorecard?.status ?? "Live"}
          </span>
        ) : (
          <time dateTime={event.startsAt}>{event.time}</time>
        )}
      </span>
      <span className="min-w-0 space-y-0.5">
        {home && away ? (
          <>
            <Team team={home} badges={badges} />
            <Team team={away} badges={badges} />
          </>
        ) : (
          <span className="line-clamp-2">{event.title}</span>
        )}
      </span>
      <span className="min-w-14 text-right">
        <Status event={event} />
      </span>
    </Link>
  );
}
