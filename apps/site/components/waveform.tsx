"use client";

import { type PointerEvent, useMemo, useState } from "react";
import { formatDate } from "@/lib/format";
import { type Day, squareWave, toChannels } from "@/lib/waveform";

const TONES = [
  "violet",
  "blue",
  "teal",
  "blue",
  "violet",
  "magenta",
  "magenta",
] as const;
const HEIGHT = 1;

export function Waveform({ days, total }: { days: Day[]; total: number }) {
  const channels = useMemo(() => toChannels(days), [days]);
  const weeks = channels[0]?.days.length ?? 1;
  const [cursor, setCursor] = useState<{ week: number; row: number } | null>(
    null,
  );
  const reading = cursor
    ? channels[cursor.row]?.days[Math.min(cursor.week, weeks - 1)]
    : null;

  function track(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const across = (event.clientX - box.left) / box.width;
    const down = (event.clientY - box.top) / box.height;
    setCursor({
      week: Math.max(0, Math.min(weeks - 1, Math.floor(across * weeks))),
      row: Math.max(0, Math.min(6, Math.floor(down * 7))),
    });
  }

  return (
    <figure className="wave">
      <figcaption>
        {reading ? (
          <>
            {formatDate(reading.date)}:{" "}
            <b className="num">
              {reading.count.toLocaleString("en")}{" "}
              {reading.count === 1 ? "contribution" : "contributions"}
            </b>
          </>
        ) : (
          <>
            <b className="num">{total.toLocaleString("en")} contributions</b> on
            GitHub in a year, one trace per weekday
          </>
        )}
      </figcaption>
      <div className="scope">
        <ol aria-hidden="true">
          {channels.map(({ weekday }) => (
            <li key={weekday}>{weekday}</li>
          ))}
        </ol>
        <div
          className="traces-area"
          aria-hidden="true"
          onPointerMove={track}
          onPointerDown={track}
          onPointerLeave={() => setCursor(null)}
        >
          {channels.map(({ weekday, levels }, row) => (
            <svg
              key={weekday}
              viewBox={`0 -0.06 ${weeks} ${HEIGHT + 0.12}`}
              preserveAspectRatio="none"
              className={`key-${TONES[row]}`}
            >
              <title>{weekday}</title>
              <path d={squareWave(levels, HEIGHT)} />
            </svg>
          ))}
          {cursor ? (
            <span
              className="cursor"
              style={{ left: `${((cursor.week + 0.5) / weeks) * 100}%` }}
            />
          ) : null}
        </div>
      </div>
    </figure>
  );
}
