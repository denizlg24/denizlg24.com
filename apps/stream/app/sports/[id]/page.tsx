import { sportsNotice } from "@repo/schemas/stream/sports";
import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { LiveView } from "@/app/sports/[id]/live-view";
import { AutoRefresh } from "@/components/sports/auto-refresh";
import { Badge } from "@/components/sports/badge";
import { Scorecard } from "@/components/sports/scorecard";
import { streamIceServers } from "@/lib/ice-servers";
import { sportsWatch } from "@/lib/sports";
import { sportsRelayEnabled } from "@/lib/sports/relay";
import { requireViewer } from "@/lib/viewer";

export const metadata: Metadata = { title: "Sports" };

export default async function SportsEventPage({
  params,
}: PageProps<"/sports/[id]">) {
  const { id } = await params;
  await requireViewer(`/sports/${id}`);
  const watch = await sportsWatch(id);
  if (!watch) notFound();

  const { event, title, subtitle } = watch;
  if (watch.streams.length > 0) {
    return (
      <>
        {event && event.state !== "finished" && <AutoRefresh seconds={30} />}
        <LiveView
          title={title}
          subtitle={subtitle}
          poster={watch.poster}
          sources={watch.streams}
          relay={
            sportsRelayEnabled()
              ? { event: id, iceServers: streamIceServers() }
              : undefined
          }
          event={event}
        />
      </>
    );
  }

  const home = event?.home;
  const away = event?.away;
  const scored = home?.score != null && away?.score != null;
  return (
    <main className="grid min-h-dvh grid-rows-[auto_1fr] px-[var(--gutter)] pt-6 pb-16">
      {event?.state === "finished" ? null : <AutoRefresh seconds={30} />}
      <Link
        href="/sports"
        data-nav
        data-nav-autofocus
        className="flex w-fit items-center gap-2 rounded py-2 font-bold"
      >
        <ArrowLeft className="size-5" aria-hidden />
        Sports
      </Link>
      <div className="mx-auto w-full max-w-5xl self-center text-center">
        <p className="text-paper/70">{subtitle}</p>
        <h1 className="mt-6 font-display text-[clamp(2.2rem,6vw,5rem)] text-balance">
          {home && away ? (
            <span className="grid items-center gap-4 md:grid-cols-[1fr_auto_1fr] md:gap-8">
              {[home, away].map((team, index) => (
                <span
                  key={index}
                  className={`flex min-w-0 flex-col items-center gap-4 break-words ${index === 0 ? "md:order-1" : "md:order-3"}`}
                >
                  {team.badge ? (
                    <Badge src={team.badge} className="size-20 md:size-28" />
                  ) : null}
                  {team.name}
                </span>
              ))}
              <span className="row-start-2 text-[0.6em] text-muted md:order-2 md:row-start-auto">
                {scored ? `${home.score} – ${away.score}` : "v"}
              </span>
            </span>
          ) : (
            title
          )}
        </h1>
        {event ? (
          <p className="mt-10 text-xl font-bold">
            {watch.dayLabel}, {event.time}
          </p>
        ) : null}
        {event?.venue ? (
          <p className="mt-1 text-paper/70">{event.venue}</p>
        ) : null}
        {event?.scorecard?.status && (
          <p className="mt-2 text-sm text-paper/70">{event.scorecard.status}</p>
        )}
        {event && scored && (
          <div className="mx-auto mt-8 max-w-xl text-left">
            <Scorecard event={event} />
          </div>
        )}
        <p className="mx-auto mt-8 max-w-md text-paper/80">
          {sportsNotice(watch)}
        </p>
      </div>
    </main>
  );
}
