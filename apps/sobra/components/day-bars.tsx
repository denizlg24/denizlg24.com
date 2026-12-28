"use client";

import { type KeyboardEvent, useRef, useState } from "react";

import { longDate, shortDate } from "@/lib/client/dates";
import { euros } from "@/lib/client/money";
import { type Bar, barKey } from "@/lib/client/spending";

/** Rough plot widths, to know how many labels fit without measuring. */
const NARROW = 320;
const WIDE = 720;

/** Every how many bars a label of `size` pixels still fits. */
const every = (count: number, plot: number, size: number) =>
  Math.max(1, Math.ceil((count * size) / plot));

export function DayBars({
  bars,
  picked,
  onPick,
  currency,
  label,
}: {
  bars: readonly Bar[];
  picked: string | null;
  onPick: (key: string | null) => void;
  currency: string;
  label: string;
}) {
  const [over, setOver] = useState<number | null>(null);
  const [stop, setStop] = useState<number | null>(null);
  const row = useRef<HTMLDivElement>(null);
  const top = Math.max(0, ...bars.map((bar) => bar.spentMinor));
  const highest = bars.findIndex((bar) => bar.spentMinor === top);
  const chosen = bars.findIndex((bar) => barKey(bar) === picked);
  const told = over ?? (chosen >= 0 ? chosen : top > 0 ? highest : -1);
  const tabStop = Math.min(
    stop ?? (chosen >= 0 ? chosen : bars.length - 1),
    bars.length - 1,
  );
  const wide = bars.some((bar) => bar.from !== bar.to);
  const size = wide ? 48 : 20;
  const narrowStep = every(bars.length, NARROW, size);
  const wideStep = every(bars.length, WIDE, size);

  const nameOf = (bar: Bar) =>
    bar.from === bar.to
      ? longDate(bar.from)
      : `${shortDate(bar.from)} to ${shortDate(bar.to)}`;
  const move = (event: KeyboardEvent) => {
    const moves: Record<string, number> = {
      ArrowLeft: tabStop - 1,
      ArrowRight: tabStop + 1,
      Home: 0,
      End: bars.length - 1,
    };
    const next = moves[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const at = Math.max(0, Math.min(bars.length - 1, next));
    setStop(at);
    const button = row.current?.children[at];
    if (button instanceof HTMLElement) button.focus();
  };

  return (
    <section aria-label={label}>
      <div
        ref={row}
        role="group"
        aria-label={`${label}, ${bars.length} bars`}
        className="flex h-[96px] items-end gap-px border-b border-before md:h-[170px] md:gap-0.5"
        onKeyDown={move}
        onPointerLeave={() => setOver(null)}
      >
        {bars.map((bar, index) => {
          const key = barKey(bar);
          const share = top > 0 ? Math.max(0, bar.spentMinor) / top : 0;
          const dim = chosen >= 0 && chosen !== index;
          return (
            <button
              key={key}
              type="button"
              tabIndex={index === tabStop ? 0 : -1}
              aria-pressed={index === chosen}
              aria-label={`${nameOf(bar)}, ${euros(bar.spentMinor, currency, { cents: true })}`}
              onPointerEnter={() => setOver(index)}
              onFocus={() => {
                setOver(index);
                setStop(index);
              }}
              onBlur={() => setOver(null)}
              onClick={() => onPick(index === chosen ? null : key)}
              className="relative flex h-full flex-1 flex-col items-center justify-end"
            >
              <span
                className={`block w-full max-w-[34px] rounded-t-[4px] ${
                  dim ? "bg-before" : "bg-primary"
                } ${over === index && !dim ? "opacity-80" : ""}`}
                style={{
                  height: `calc((100% - 24px) * ${share})`,
                  minHeight: share > 0 ? 2 : 0,
                }}
              />
              {index === told ? (
                <span
                  className={`absolute text-xs font-semibold whitespace-nowrap md:text-[13px] ${
                    index < bars.length * 0.12
                      ? "left-0"
                      : index > bars.length * 0.88
                        ? "right-0"
                        : "left-1/2 -translate-x-1/2"
                  }`}
                  style={{
                    bottom: `calc((100% - 24px) * ${share} + 4px)`,
                  }}
                >
                  {euros(bar.spentMinor, currency, { cents: true })}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      <div
        aria-hidden="true"
        className="flex gap-px pt-1.5 text-xs text-muted md:gap-0.5 md:text-[13px]"
      >
        {bars.map((bar, index) => (
          <span
            key={barKey(bar)}
            className={`flex flex-1 justify-center whitespace-nowrap ${
              index % narrowStep === 0 ? "" : "max-md:invisible"
            } ${index % wideStep === 0 ? "" : "md:invisible"} ${
              wide && index === 0 ? "justify-start!" : ""
            } ${wide && index > bars.length - 3 ? "invisible" : ""}`}
          >
            <span className="w-max shrink-0">
              {wide ? shortDate(bar.from) : Number(bar.from.slice(8))}
            </span>
          </span>
        ))}
      </div>
    </section>
  );
}
