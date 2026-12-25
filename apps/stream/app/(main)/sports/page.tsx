import {
  liveEvents,
  sportsChannels,
  sportsSections,
} from "@repo/schemas/stream/sports";
import type { Metadata } from "next";
import Link from "next/link";

import { Row } from "@/components/browse/row";
import { EmptyState, GridPage } from "@/components/grid/grid-page";
import { AutoRefresh } from "@/components/sports/auto-refresh";
import { EventRow } from "@/components/sports/event-row";
import { ChannelTile, LiveTile } from "@/components/sports/live-tile";
import { sportsListing } from "@/lib/sports";
import { requireViewer } from "@/lib/viewer";

export const metadata: Metadata = { title: "Sports" };

function hrefFor(day: string | null, sport: string | null): string {
  const query = new URLSearchParams();
  if (day) query.set("day", day);
  if (sport) query.set("sport", sport);
  return query.size > 0 ? `/sports?${query}` : "/sports";
}

export default async function SportsPage({
  searchParams,
}: PageProps<"/sports">) {
  const [query] = await Promise.all([searchParams, requireViewer("/sports")]);
  const listing = await sportsListing();
  const { days, sports } = listing;

  const today = days[0]?.id ?? "";

  const dayOptions = listing.yesterday ? [listing.yesterday, ...days] : days;
  const day = dayOptions.find(({ id }) => id === query.day)?.id ?? today;
  const sport = sports.find(({ id }) => id === query.sport)?.id ?? null;
  const live = liveEvents(listing, sport);
  const channels = sportsChannels(listing, sport);
  const sections = sportsSections(listing, day, sport);
  const dayParam = day === today ? null : day;

  return (
    <div className="pb-4">
      <AutoRefresh seconds={60} />
      <GridPage heading="Sports">
        <nav
          aria-label="Sport"
          className="scrollbar-none -mx-[var(--gutter)] flex gap-2 overflow-x-auto px-[var(--gutter)] py-1"
        >
          {[{ id: null, label: "All sports" }, ...sports].map((option) => (
            <Link
              key={option.label}
              href={hrefFor(dayParam, option.id)}
              scroll={false}
              data-nav
              aria-current={option.id === sport ? "true" : undefined}
              className={`rounded-full border px-4 py-1.5 text-sm whitespace-nowrap transition-colors ${option.id === sport ? "border-paper bg-paper font-bold text-ink" : "border-paper/30 hover:border-paper/70"}`}
            >
              {option.label}
            </Link>
          ))}
        </nav>

        {live.length > 0 ? (
          <div className="-mx-[var(--gutter)]">
            <Row label="Live now">
              {live.map((event) => (
                <li key={event.id} className="tile tile-wide">
                  <LiveTile event={event} />
                </li>
              ))}
            </Row>
          </div>
        ) : null}

        {channels.length > 0 ? (
          <div className="-mx-[var(--gutter)]">
            <Row label="Channels">
              {channels.map((channel) => (
                <li key={channel.id} className="tile tile-wide">
                  <ChannelTile channel={channel} />
                </li>
              ))}
            </Row>
          </div>
        ) : null}

        <div>
          <nav
            aria-label="Day"
            className="scrollbar-none -mx-[var(--gutter)] flex gap-6 overflow-x-auto px-[var(--gutter)] py-1 md:gap-8"
          >
            {dayOptions.map(({ id: value, label }) => (
              <Link
                key={value}
                href={hrefFor(value === today ? null : value, sport)}
                scroll={false}
                data-nav
                aria-current={value === day ? "date" : undefined}
                className={`rounded py-2 font-display text-2xl whitespace-nowrap transition-colors md:text-3xl ${value === day ? "text-paper" : "text-muted hover:text-paper"}`}
              >
                {label}
              </Link>
            ))}
          </nav>

          {sections.length === 0 ? (
            <EmptyState
              title="Nothing on this day"
              body="We don’t know of any matches here yet. Try another day, or look across all sports."
            />
          ) : (
            sections.map((section) => (
              <section
                key={section.sport}
                aria-labelledby={`sport-${section.sport}`}
                className="grid gap-x-10 gap-y-2 pt-8 lg:grid-cols-[13rem_minmax(0,1fr)]"
              >
                <h2
                  id={`sport-${section.sport}`}
                  className="font-display text-3xl lg:sticky lg:top-24 lg:self-start"
                >
                  {section.label}
                </h2>
                <div className="space-y-6">
                  {section.groups.map(({ competition, events }) => (
                    <div key={competition ?? ""}>
                      {competition || section.groups.length > 1 ? (
                        <h3 className="pb-2 font-bold text-paper/80">
                          {competition ?? "More"}
                        </h3>
                      ) : null}
                      <ul className="grid gap-x-10 sm:grid-cols-2 2xl:grid-cols-3">
                        {events.map((event) => (
                          <li key={event.id} className="min-w-0">
                            <EventRow event={event} />
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </section>
            ))
          )}
        </div>

        <p className="pt-6 text-sm text-muted">
          Times are for {listing.place}. Fixtures from{" "}
          <a
            href="https://fixturedownload.com"
            target="_blank"
            rel="noreferrer"
            className="underline"
          >
            fixturedownload.com
          </a>{" "}
          and{" "}
          <a
            href="https://github.com/jolpica/jolpica-f1"
            target="_blank"
            rel="noreferrer"
            className="underline"
          >
            Jolpica
          </a>
          . Scores and team badges from{" "}
          <a
            href="https://www.nhl.com/scores"
            target="_blank"
            rel="noreferrer"
            className="underline"
          >
            NHL
          </a>
          {", "}
          <a
            href="https://www.nfl.com/teams/"
            target="_blank"
            rel="noreferrer"
            className="underline"
          >
            NFL
          </a>
          {" and "}
          <a
            href="https://www.openligadb.de/"
            target="_blank"
            rel="noreferrer"
            className="underline"
          >
            OpenLigaDB
          </a>
          .
        </p>
      </GridPage>
    </div>
  );
}
