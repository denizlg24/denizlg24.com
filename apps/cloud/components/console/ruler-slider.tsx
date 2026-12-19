"use client";

import { Slider } from "@repo/ui/slider";
import { cn } from "@repo/ui/utils";
import { useEffect, useRef, useState } from "react";
import { stepAt, stepIndex } from "@/lib/console/resource-scale";
import { clampToAllowed, rulerTicks, scaleFraction } from "@/lib/console/ruler";

const ROOT = cn(
  "py-3 data-[disabled]:cursor-not-allowed",
  "[&_[data-slot=slider-track]]:mx-px [&_[data-slot=slider-track]]:h-2.5 [&_[data-slot=slider-track]]:rounded-none [&_[data-slot=slider-track]]:bg-transparent",
  "[&_[data-slot=slider-range]]:rounded-none",
);
const THUMB =
  "h-5 w-[3px] rounded-none border-0 bg-accent-strong shadow-none focus-visible:ring-4";
const HATCH =
  "repeating-linear-gradient(135deg, color-mix(in oklab, var(--muted-foreground) 55%, transparent) 0 1px, transparent 1px 5px)";
const FALLBACK_WIDTH = 480;

function percent(fraction: number): string {
  return `${fraction * 100}%`;
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(FALLBACK_WIDTH);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

/**
 * A snapping slider drawn as a square meter over a ruler: a tick per step,
 * labelled majors thinned to the width, the current step's tick marked.
 * `allowed` narrows what may be picked without shrinking the ruler; `takenFrom`
 * hatches the scale from that value up; `ghost` replaces fill and thumb with a
 * dashed marker (a derived value the control is not setting).
 */
export function RulerSlider({
  steps,
  value,
  onChange,
  label,
  valueText,
  majors,
  format,
  labelGapPx = 36,
  allowed,
  takenFrom = null,
  ghost = null,
  tone = "accent",
  disabled = false,
}: {
  steps: readonly number[];
  value: number;
  onChange: (value: number) => void;
  label: string;
  valueText: (value: number) => string;
  majors: (value: number) => boolean;
  format: (value: number) => string;
  labelGapPx?: number;
  allowed?: readonly number[];
  takenFrom?: number | null;
  ghost?: number | null;
  tone?: "accent" | "warning";
  disabled?: boolean;
}) {
  const { ref, width } = useWidth();
  const index = stepIndex(steps, value);
  const shown = ghost ?? value;
  const ticks = rulerTicks(steps, {
    majors,
    current: shown,
    format,
    minLabelGap: labelGapPx / Math.max(width, 1),
  });
  const takenFraction =
    takenFrom === null ? null : scaleFraction(steps, takenFrom);

  return (
    <div ref={ref} className="flex w-full min-w-0 flex-col">
      <div className="relative">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-1/2 h-3 -translate-y-1/2 border border-border bg-surface"
        >
          {takenFraction !== null && takenFraction < 1 ? (
            <div
              className="absolute inset-y-0 right-0"
              style={{ left: percent(takenFraction), backgroundImage: HATCH }}
            />
          ) : null}
          {ghost !== null ? (
            <div
              className="absolute inset-y-0 left-0 bg-accent/25"
              style={{ width: percent(scaleFraction(steps, ghost)) }}
            />
          ) : null}
        </div>
        {ghost !== null ? (
          <div
            aria-hidden
            className="pointer-events-none absolute top-1/2 h-5 w-[3px] -translate-x-1/2 -translate-y-1/2 border border-dashed border-accent-strong/80"
            style={{ left: percent(scaleFraction(steps, ghost)) }}
          />
        ) : null}
        <Slider
          min={0}
          max={Math.max(steps.length - 1, 1)}
          step={1}
          value={[index]}
          disabled={disabled || steps.length < 2}
          onValueChange={([next]) => {
            if (next === undefined) return;
            const picked = stepAt(steps, next);
            const landed = allowed ? clampToAllowed(allowed, picked) : picked;
            if (landed !== null && landed !== value) onChange(landed);
          }}
          className={cn(
            ROOT,
            tone === "warning"
              ? "[&_[data-slot=slider-range]]:bg-status-warning"
              : "[&_[data-slot=slider-range]]:bg-accent",
            ghost !== null &&
              "data-[disabled]:opacity-100 [&_[data-slot=slider-range]]:opacity-0 [&_[data-slot=slider-thumb]]:opacity-0",
          )}
          thumbClassName={THUMB}
          thumbProps={{
            "aria-label": label,
            "aria-valuetext": valueText(stepAt(steps, index)),
          }}
        />
      </div>
      <div aria-hidden className="relative mx-px h-6">
        {ticks.map((tick) => {
          const edge =
            tick.fraction < 0.04
              ? "translate-x-0"
              : tick.fraction > 0.96
                ? "-translate-x-full"
                : "-translate-x-1/2";
          return (
            <div
              key={tick.value}
              className="absolute top-0"
              style={{ left: percent(tick.fraction) }}
            >
              <div
                className={cn(
                  "-translate-x-1/2",
                  tick.current
                    ? "h-2.5 w-0.5 bg-accent-strong"
                    : tick.major
                      ? "h-2 w-px bg-muted-foreground/80"
                      : "h-1 w-px bg-muted-foreground/45",
                )}
              />
              {tick.label ? (
                <span
                  className={cn(
                    "absolute top-2.5 font-mono text-[10px] leading-none tabular-nums whitespace-nowrap",
                    edge,
                    tick.current
                      ? "text-accent-strong"
                      : "text-muted-foreground",
                  )}
                >
                  {tick.label}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
