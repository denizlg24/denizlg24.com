"use client";

import { compact, percent, tone } from "@/lib/utils";
import { hasVolume, volumeSummary } from "@/lib/volume";
import { sessionEnded, useDailyBars } from "./use-daily";

const labels = {
  today: "Today",
  "1W": "1W",
  "1M": "1M",
  "3M": "3M",
  "1Y": "1Y",
} as const;

/** Average daily volume over trailing windows, each against the window before. */
export function VolumeStrip({
  ticker,
  onOpen,
}: {
  ticker: string;
  onOpen?: () => void;
}) {
  const { data, error } = useDailyBars(ticker);
  if (error || (data && !hasVolume(data.points))) return null;
  const closed = sessionEnded(data?.quote);
  const windows = data
    ? volumeSummary(data.points, {
        timeZone: data.timezone,
        sessionClosed: closed,
      })
    : [];
  return (
    <div className="volume-strip" aria-busy={!data || undefined}>
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          title="Open the volume analysis (VOLU)"
        >
          Avg volume
        </button>
      ) : (
        <span>Avg volume</span>
      )}
      <dl>
        {data
          ? windows.map((item) => (
              <div
                key={item.key}
                title={
                  item.key === "today"
                    ? `${item.partial ? "Session in progress" : "Full session"}, ${item.through}`
                    : `${compact(item.volume)} in ${item.sessions} completed sessions to ${item.through}, against the ${item.sessions} before`
                }
              >
                <dt>
                  {item.key === "today" && closed && item.through
                    ? "Last session"
                    : labels[item.key]}
                </dt>
                <dd>{compact(item.average)}</dd>
                {item.partial ? (
                  <dd className="muted">
                    {item.ofPrevious == null
                      ? "so far"
                      : `so far, ${item.ofPrevious.toFixed(0)}% of prior day`}
                  </dd>
                ) : (
                  <dd className={tone(item.change)}>{percent(item.change)}</dd>
                )}
              </div>
            ))
          : Object.values(labels).map((label) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  <span className="number-placeholder" />
                </dd>
              </div>
            ))}
      </dl>
    </div>
  );
}
