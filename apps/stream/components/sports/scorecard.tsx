import type { SportsEvent, SportsScorecard } from "@repo/schemas/stream/sports";

import { Badge } from "./badge";

export function hasScore(event?: SportsEvent | null) {
  return event?.home?.score != null && event.away?.score != null;
}

export function Scorecard({ event }: { event: SportsEvent }) {
  const { home, away, scorecard } = event;
  if (!home || !away || !hasScore(event)) return null;
  const rows = [
    ...(scorecard?.periods ?? []),
    ...(scorecard?.statistics ?? []),
  ];
  const source =
    scorecard?.source === "NHL"
      ? { name: "NHL", url: "https://www.nhl.com/scores" }
      : scorecard?.source === "OpenLigaDB"
        ? { name: "OpenLigaDB", url: "https://www.openligadb.de/" }
        : null;

  return (
    <div className="space-y-3">
      <table className="w-full border-collapse text-sm tabular-nums">
        <caption className="sr-only">Box score</caption>
        <thead className="text-paper/80">
          <tr>
            <th scope="col" className="pb-2 pr-4 text-left font-medium">
              Box score
            </th>
            {[home, away].map((team) => (
              <th
                key={team.name}
                scope="col"
                className="w-[30%] px-2 pb-2 font-medium"
              >
                <span className="flex flex-col items-center gap-1">
                  <Badge src={team.badge} className="size-6" />
                  <span>{team.name}</span>
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ label, home, away }) => (
            <tr key={label} className="border-t border-hairline">
              <th scope="row" className="py-2 pr-4 text-left font-medium">
                {label}
              </th>
              <td className="px-2 py-2 text-center">{home}</td>
              <td className="px-2 py-2 text-center">{away}</td>
            </tr>
          ))}
          <tr className="border-t border-hairline font-bold">
            <th scope="row" className="py-2 pr-4 text-left">
              Score
            </th>
            <td className="px-2 py-2 text-center">{home.score}</td>
            <td className="px-2 py-2 text-center">{away.score}</td>
          </tr>
        </tbody>
      </table>
      {scorecard?.skaters && (
        <details className="border-t border-hairline pt-2">
          <summary className="cursor-pointer font-semibold text-sm">
            Player stats
          </summary>
          <div className="mt-3 grid gap-4">
            <Skaters team={home.name} players={scorecard.skaters.home} />
            <Skaters team={away.name} players={scorecard.skaters.away} />
          </div>
        </details>
      )}
      {source && (
        <a
          href={source.url}
          target="_blank"
          rel="noreferrer"
          className="inline-block text-xs text-paper/70 underline"
        >
          {source.name}
        </a>
      )}
    </div>
  );
}

function Skaters({
  team,
  players,
}: {
  team: string;
  players: NonNullable<SportsScorecard["skaters"]>["home"];
}) {
  if (!players.length) return null;
  return (
    <table className="w-full border-collapse text-sm tabular-nums">
      <caption className="pb-2 text-left font-semibold">{team}</caption>
      <thead>
        <tr className="text-paper/70">
          <th scope="col" className="text-left font-medium">
            Skater
          </th>
          <th scope="col" className="px-1 text-right font-medium">
            G
          </th>
          <th scope="col" className="px-1 text-right font-medium">
            A
          </th>
          <th scope="col" className="px-1 text-right font-medium">
            PTS
          </th>
          <th scope="col" className="px-1 text-right font-medium">
            SOG
          </th>
        </tr>
      </thead>
      <tbody>
        {players.map((player, index) => (
          <tr
            key={`${player.name}-${index}`}
            className="border-t border-hairline"
          >
            <th scope="row" className="py-1 pr-1 text-left font-normal">
              {player.name}
            </th>
            <td className="px-1 text-right">{player.goals}</td>
            <td className="px-1 text-right">{player.assists}</td>
            <td className="px-1 text-right">{player.points}</td>
            <td className="px-1 text-right">{player.shots}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
