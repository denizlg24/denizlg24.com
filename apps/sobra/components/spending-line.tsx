"use client";

import type { SobraOverview } from "@repo/schemas/sobra";
import { type KeyboardEvent, useState } from "react";

import {
  longDate,
  monthBefore,
  monthName,
  shortDate,
} from "@/lib/client/dates";
import { euros, plain } from "@/lib/client/money";
import { ticks } from "@/lib/client/scale";

const TIP = 190;
/** Days that must lie between two dates on the axis for both to fit. */
const LABEL_ROOM = 4;

export function SpendingLine({ overview }: { overview: SobraOverview }) {
  const [at, setAt] = useState<number | null>(null);
  const { line, period, currency, availableMinor, forecastMinor, spentMinor } =
    overview;
  const now = monthName(period);
  const before = monthBefore(period);
  const today = Math.min(period.day, line.length) - 1;
  const end = period.days - 1;
  const last = line.length - 1;
  const hasLast = line.some((day) => day.lastMinor !== null);
  const over = availableMinor !== null && forecastMinor > availableMinor;
  const ahead = today < end;

  const top = Math.max(
    availableMinor ?? 0,
    forecastMinor,
    ...line.flatMap((day) => [day.spentMinor ?? 0, day.lastMinor ?? 0]),
  );
  const steps = ticks(top, 100_00);
  const ceiling = steps.at(-1) ?? 1;
  const x = (index: number) => (last > 0 ? (index / last) * 100 : 0);
  const y = (minor: number) => 100 - (Math.max(0, minor) / ceiling) * 100;
  const points = (values: readonly (number | null)[]) =>
    values
      .flatMap((value, index) =>
        value === null ? [] : [`${x(index)},${y(value)}`],
      )
      .join(" ");
  const spent = points(line.map((day) => day.spentMinor));
  const projected = (index: number) =>
    spentMinor +
    ((forecastMinor - spentMinor) * (index - today)) / Math.max(1, end - today);

  const dates = line
    .map((day, index) => ({ date: day.date, index }))
    .filter(
      ({ index }) =>
        index % 7 === 0 &&
        Math.abs(index - today) >= LABEL_ROOM &&
        index <= end,
    );

  const step = (event: KeyboardEvent) => {
    const from = at ?? today;
    const moves: Record<string, number> = {
      ArrowLeft: from - 1,
      ArrowDown: from - 1,
      ArrowRight: from + 1,
      ArrowUp: from + 1,
      PageDown: from - 7,
      PageUp: from + 7,
      Home: 0,
      End: last,
    };
    const next = moves[event.key];
    if (event.key === "Escape") setAt(null);
    if (next === undefined) return;
    event.preventDefault();
    setAt(Math.max(0, Math.min(last, next)));
  };
  const follow = (event: React.PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const share = (event.clientX - box.left) / box.width;
    setAt(Math.max(0, Math.min(last, Math.round(share * last))));
  };

  const read = (index: number) => {
    const day = line[index];
    if (!day) return [];
    return [
      index > end
        ? null
        : day.spentMinor !== null
          ? { name: now, minor: day.spentMinor }
          : { name: "Forecast", minor: projected(index) },
      day.lastMinor === null ? null : { name: before, minor: day.lastMinor },
    ].filter((row) => row !== null);
  };
  const shown = at === null ? null : (line[at] ?? null);
  const dateOf = (index: number) =>
    index > end ? `Day ${index + 1}` : longDate(line[index]?.date ?? "");
  const rows = at === null ? [] : read(at);
  const focus = at ?? today;

  const summary = [
    `Spent ${euros(spentMinor, currency)} by ${longDate(period.today)}`,
    overview.lastSpentMinor === null
      ? null
      : `${euros(overview.lastSpentMinor, currency)} at the same point in ${before}`,
    `forecast ${euros(forecastMinor, currency)}`,
    availableMinor === null
      ? null
      : `budget ${euros(availableMinor, currency)}`,
  ]
    .filter((part) => part !== null)
    .join(", ");

  return (
    <section>
      <div className="mb-3.5 flex flex-wrap justify-between gap-x-5 gap-y-2">
        <h2 className="hidden text-[19px] font-bold md:block">
          Spending so far
        </h2>
        <h2 className="sr-only md:hidden">Spending so far</h2>
        <div className="flex flex-wrap gap-x-[22px] gap-y-1 text-sm">
          <span className="flex items-center gap-2">
            <i className="w-[18px] border-t-[3px] border-primary" />
            {now}
          </span>
          {ahead ? (
            <span className="flex items-center gap-2">
              <i
                className={`w-[18px] border-t-[3px] border-dotted ${over ? "border-over" : "border-primary"}`}
              />
              Forecast
            </span>
          ) : null}
          {hasLast ? (
            <span className="flex items-center gap-2">
              <i className="w-[18px] border-t-[3px] border-before" />
              {before}
            </span>
          ) : null}
        </div>
      </div>
      <div className="pt-2 pr-2 pb-8 md:pl-[46px]">
        <div className="relative h-[170px] md:h-[270px]">
          {steps.map((minor) => (
            <span
              key={minor}
              className="absolute inset-x-0 h-px bg-line"
              style={{ top: `${y(minor)}%` }}
            >
              <span className="absolute top-[-9px] left-[-46px] hidden text-[13px] text-muted md:block">
                {plain(minor, currency)}
              </span>
            </span>
          ))}
          <svg
            aria-hidden="true"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="absolute inset-0 h-full w-full overflow-visible"
          >
            <polygon
              points={`0,100 ${spent} ${x(today)},100`}
              className="fill-primary"
              fillOpacity="0.1"
            />
            {availableMinor === null ? null : (
              <path
                d={`M0 ${y(availableMinor)}H100`}
                className="stroke-ink"
                strokeWidth="1.5"
                vectorEffect="non-scaling-stroke"
              />
            )}
            <polyline
              points={points(line.map((day) => day.lastMinor))}
              fill="none"
              className="stroke-before"
              strokeWidth="2"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
            <polyline
              points={spent}
              fill="none"
              className="stroke-primary"
              strokeWidth="3"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
            {ahead ? (
              <path
                d={`M${x(today)} ${y(spentMinor)}L${x(end)} ${y(forecastMinor)}`}
                className={over ? "stroke-over" : "stroke-primary"}
                strokeWidth="2.5"
                strokeDasharray="3 6"
                strokeLinecap="round"
                fill="none"
                vectorEffect="non-scaling-stroke"
              />
            ) : null}
          </svg>
          <span
            className="absolute -mt-[7px] -ml-[7px] size-3.5 rounded-full border-2 border-ground bg-primary"
            style={{ left: `${x(today)}%`, top: `${y(spentMinor)}%` }}
          />
          {availableMinor === null ? null : (
            <span
              className="absolute left-0 -mt-[23px] bg-ground pr-1.5 text-[13px] font-semibold"
              style={{ top: `${y(availableMinor)}%` }}
            >
              Budget {euros(availableMinor, currency)}
            </span>
          )}
          {dates.map(({ date, index }) => (
            <span
              key={date}
              className="absolute top-full mt-2 text-[13px] whitespace-nowrap text-muted"
              style={{
                left: `${x(index)}%`,
                transform: index === 0 ? undefined : "translateX(-50%)",
              }}
            >
              {shortDate(date)}
            </span>
          ))}
          <span
            className="absolute top-full mt-2 text-[13px] font-semibold"
            style={{
              left: `${x(today)}%`,
              transform: `translateX(-${today === 0 ? 0 : today >= last - 1 ? 85 : 50}%)`,
            }}
          >
            Today
          </span>
          <div
            role="slider"
            tabIndex={0}
            aria-label={`Spending by day. ${summary}`}
            aria-valuemin={1}
            aria-valuemax={line.length}
            aria-valuenow={focus + 1}
            aria-valuetext={`${dateOf(focus)}: ${read(focus)
              .map((row) => `${row.name} ${euros(row.minor, currency)}`)
              .join(", ")}`}
            className="absolute inset-0 touch-pan-y"
            onPointerMove={follow}
            onPointerDown={follow}
            onPointerLeave={(event) => {
              // A finger always leaves: what it picked stays until focus moves.
              if (event.pointerType === "mouse") setAt(null);
            }}
            onKeyDown={step}
            onBlur={() => setAt(null)}
          />
          {shown && at !== null ? (
            <>
              <span
                className="pointer-events-none absolute inset-y-0 w-px bg-ink"
                style={{ left: `${x(at)}%` }}
              />
              <div
                className="pointer-events-none absolute -top-1.5 z-[1] rounded-[6px] bg-ink px-3 py-2.5 text-sm text-ground"
                style={{
                  width: TIP,
                  left:
                    x(at) > 50
                      ? `max(0px, calc(${x(at)}% - ${TIP + 12}px))`
                      : `min(calc(100% - ${TIP}px), calc(${x(at)}% + 12px))`,
                }}
              >
                <b>{dateOf(at)}</b>
                {rows.map((row) => (
                  <span key={row.name} className="flex justify-between">
                    {row.name}
                    <b>{euros(row.minor, currency)}</b>
                  </span>
                ))}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </section>
  );
}
