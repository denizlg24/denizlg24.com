import type { SportsChannel, SportsEvent } from "@repo/schemas/stream/sports";
import { Play } from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/sports/badge";

export function LiveTile({ event }: { event: SportsEvent }) {
  const { home, away } = event;
  return (
    <Link
      href={`/sports/${event.id}`}
      data-nav
      className="group/live relative flex aspect-video w-full flex-col justify-between overflow-hidden rounded-[4px] bg-lift p-3 outline-offset-2 transition-colors duration-200 hover:bg-paper/15 md:p-4"
    >
      {event.poster ? (
        <>
          <img
            src={event.poster}
            alt=""
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            className="absolute inset-0 size-full object-cover"
          />
          <span
            aria-hidden
            className="absolute inset-0 bg-linear-to-t from-ink/90 via-ink/50 to-ink/30"
          />
        </>
      ) : null}
      <span className="relative flex items-center gap-2 text-sm">
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-ember" />
        <span className="truncate text-paper/80">
          {event.competition ?? event.sportLabel}
        </span>
      </span>
      <span className="relative flex items-end justify-between gap-3">
        <span className="min-w-0 font-display text-[clamp(1.15rem,1.7vw,1.9rem)]">
          {home && away ? (
            [home, away].map((team, index) => (
              <span key={index} className="flex items-center gap-2">
                {team.badge ? <Badge src={team.badge} /> : null}
                <span className="truncate leading-[1.2]">{team.name}</span>
                {team.score !== null && (
                  <span className="ml-auto pl-2 font-bold font-sans text-sm tabular-nums">
                    {team.score}
                  </span>
                )}
              </span>
            ))
          ) : (
            <span className="line-clamp-3">{event.title}</span>
          )}
        </span>
        {event.onStream ? (
          <Play
            aria-hidden
            className="size-6 shrink-0 fill-paper text-paper transition-transform group-hover/live:scale-110 md:size-7"
          />
        ) : null}
      </span>
    </Link>
  );
}

export function ChannelTile({ channel }: { channel: SportsChannel }) {
  return (
    <Link
      href={`/sports/${channel.id}`}
      data-nav
      aria-label={channel.name}
      className="grid aspect-video w-full place-items-center overflow-hidden rounded-[4px] bg-lift p-4 text-center outline-offset-2 transition-colors duration-200 hover:bg-paper/15"
    >
      {channel.logo ? (
        <img
          src={channel.logo}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="max-h-full max-w-[80%] object-contain"
        />
      ) : (
        <span className="line-clamp-3 font-display text-[clamp(1.3rem,2vw,2.2rem)] text-balance">
          {channel.name}
        </span>
      )}
    </Link>
  );
}
