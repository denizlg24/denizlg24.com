"use client";

import { DEFAULT_CPU_LIMIT } from "@repo/schemas/cloud";
import { Slider } from "@repo/ui/slider";
import { Switch } from "@repo/ui/switch";
import { cn } from "@repo/ui/utils";
import type { ComponentType, ReactNode } from "react";
import { useId } from "react";
import {
  type CapacityShare,
  capacityShare,
  ceilingSteps,
  cpuSteps,
  cpuValueText,
  effectiveCeilingMb,
  formatMb,
  type ResourceKey,
  type ResourceValues,
  reservationSteps,
  stepAt,
  stepIndex,
  withReservation,
} from "@/lib/console/resource-scale";
import { deployCapacityQuery } from "@/lib/overview-queries";
import { ALL } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";

export type ResourceRow = ComponentType<{
  field: ResourceKey;
  label: string;
  children: ReactNode;
}>;

export const RESOURCE_LABEL: Record<ResourceKey, string> = {
  memoryReservationMb: "Memory",
  memoryLimitMb: "Memory ceiling",
  cpuLimit: "CPU",
};

const SLIDER =
  "py-2 [&_[data-slot=slider-track]]:h-1 [&_[data-slot=slider-track]]:bg-border";
const THUMB =
  "size-3.5 border-accent-strong bg-background shadow-none dark:bg-accent-strong";
const VALUE =
  "shrink-0 font-mono text-xs tabular-nums text-accent-strong sm:w-32 sm:text-right";
const CONTROL =
  "flex flex-col-reverse gap-1 sm:flex-row sm:items-center sm:gap-4";

function StepSlider({
  steps,
  value,
  onChange,
  label,
  valueText,
  disabled,
}: {
  steps: readonly number[];
  value: number;
  onChange: (value: number) => void;
  label: string;
  valueText: (value: number) => string;
  disabled?: boolean;
}) {
  const index = stepIndex(steps, value);
  return (
    <Slider
      min={0}
      max={Math.max(steps.length - 1, 1)}
      step={1}
      value={[index]}
      disabled={disabled || steps.length < 2}
      onValueChange={([next]) => {
        if (next === undefined) return;
        const stepped = stepAt(steps, next);
        if (stepped !== value) onChange(stepped);
      }}
      className={SLIDER}
      thumbClassName={THUMB}
      thumbProps={{
        "aria-label": label,
        "aria-valuetext": valueText(stepAt(steps, index)),
      }}
    />
  );
}

function Meaning({
  children,
  aside,
}: {
  children: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <div className="flex min-h-5 items-center justify-between gap-3">
      <p className="min-w-0 text-xs text-muted-foreground">{children}</p>
      {aside}
    </div>
  );
}

function Issue({ text }: { text: string | undefined }) {
  return text ? (
    <p role="alert" className="text-xs text-status-critical">
      {text}
    </p>
  ) : null;
}

function CapacityMeter({
  share,
  loading,
}: {
  share: CapacityShare;
  loading: boolean;
}) {
  const { allocatableMb, othersMb, thisMb, committedMb, freeAfterMb, overMb } =
    share;
  if (loading) {
    return (
      <div className="flex flex-col gap-1.5">
        <div className="h-1 w-full rounded-full bg-border/60" />
        <p className="text-xs text-muted-foreground tabular-nums">—</p>
      </div>
    );
  }
  if (allocatableMb === null || freeAfterMb === null) {
    return (
      <div className="flex flex-col gap-1.5">
        <div
          aria-hidden
          className="h-1 w-full border-t border-dashed border-border"
        />
        <p className="text-xs text-muted-foreground tabular-nums">
          {formatMb(committedMb)} committed · capacity unknown
        </p>
      </div>
    );
  }
  const scale = Math.max(allocatableMb, committedMb, 1);
  const over = overMb > 0;
  const summary = `${formatMb(committedMb)} of ${formatMb(allocatableMb)} committed`;
  const after = over
    ? `${formatMb(overMb)} over`
    : `${formatMb(freeAfterMb)} free after this`;
  return (
    <div className="flex flex-col gap-1.5">
      <div
        role="meter"
        aria-label="Host memory committed"
        aria-valuemin={0}
        aria-valuemax={allocatableMb}
        aria-valuenow={Math.min(committedMb, allocatableMb)}
        aria-valuetext={`${summary}, ${after}`}
        className="flex h-1 w-full overflow-hidden rounded-full bg-border"
      >
        <div
          className="h-full bg-muted-foreground/60 transition-[width] motion-reduce:transition-none"
          style={{ width: `${(othersMb / scale) * 100}%` }}
        />
        <div
          className={cn(
            "h-full transition-[width] motion-reduce:transition-none",
            over ? "bg-status-warning" : "bg-accent-strong",
          )}
          style={{ width: `${(thisMb / scale) * 100}%` }}
        />
      </div>
      <p className="text-xs text-muted-foreground tabular-nums">
        {summary} ·{" "}
        <span className={cn(over && "text-status-warning")}>{after}</span>
      </p>
    </div>
  );
}

/**
 * Reservation, ceiling and CPU as snapping sliders, each with one line of what
 * it does, and the reservation against the host's committed memory.
 * `savedReservationMb` is this site's reservation as the host already counts
 * it; null for a site that does not exist yet.
 */
export function ResourceSliders({
  value,
  onChange,
  row: Row,
  savedReservationMb = null,
  disabled = false,
  issues = {},
}: {
  value: ResourceValues;
  onChange: (next: ResourceValues) => void;
  row: ResourceRow;
  savedReservationMb?: number | null;
  disabled?: boolean;
  issues?: Partial<Record<ResourceKey, string | undefined>>;
}) {
  const autoId = useId();
  const capacity = useQuery(deployCapacityQuery, ALL);
  const share = capacityShare(
    {
      allocatableMb: capacity.data?.allocatableMb ?? null,
      committedMb: capacity.data?.committedMb ?? 0,
    },
    value.memoryReservationMb,
    capacity.data ? savedReservationMb : null,
  );
  const auto = value.memoryLimitMb === null;
  const ceiling = effectiveCeilingMb(value);
  const reservation = reservationSteps(value.memoryReservationMb, share.roomMb);
  const ceilings = ceilingSteps(value.memoryReservationMb, value.memoryLimitMb);
  const cores = cpuSteps(value.cpuLimit);
  const atDefault = value.cpuLimit === DEFAULT_CPU_LIMIT;

  return (
    <>
      <Row
        field="memoryReservationMb"
        label={RESOURCE_LABEL.memoryReservationMb}
      >
        <div className="flex flex-col gap-1.5">
          <div className={CONTROL}>
            <StepSlider
              steps={reservation}
              value={value.memoryReservationMb}
              label="Memory reservation"
              valueText={formatMb}
              disabled={disabled}
              onChange={(next) => onChange(withReservation(value, next))}
            />
            <span className={VALUE}>{formatMb(value.memoryReservationMb)}</span>
          </div>
          <CapacityMeter
            share={share}
            loading={capacity.loading && !capacity.error}
          />
          <Meaning>Kept for this site when memory is tight</Meaning>
          <Issue text={issues.memoryReservationMb} />
        </div>
      </Row>

      <Row field="memoryLimitMb" label={RESOURCE_LABEL.memoryLimitMb}>
        <div className="flex flex-col gap-1.5">
          <div className={CONTROL}>
            <StepSlider
              steps={ceilings}
              value={ceiling}
              label="Memory ceiling"
              valueText={(mb) =>
                auto ? `automatic, ${formatMb(mb)}` : formatMb(mb)
              }
              disabled={disabled || auto}
              onChange={(next) => onChange({ ...value, memoryLimitMb: next })}
            />
            <span className={cn(VALUE, auto && "text-muted-foreground")}>
              {auto ? `auto · ${formatMb(ceiling)}` : formatMb(ceiling)}
            </span>
          </div>
          <Meaning
            aside={
              <label
                htmlFor={autoId}
                className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
              >
                <Switch
                  id={autoId}
                  size="sm"
                  checked={auto}
                  disabled={disabled}
                  onCheckedChange={(checked) =>
                    onChange({
                      ...value,
                      memoryLimitMb: checked ? null : ceiling,
                    })
                  }
                />
                Auto
              </label>
            }
          >
            Hard limit — the container restarts past it
          </Meaning>
          <Issue text={issues.memoryLimitMb} />
        </div>
      </Row>

      <Row field="cpuLimit" label={RESOURCE_LABEL.cpuLimit}>
        <div className="flex flex-col gap-1.5">
          <div className={CONTROL}>
            <StepSlider
              steps={cores}
              value={value.cpuLimit}
              label="CPU limit"
              valueText={cpuValueText}
              disabled={disabled}
              onChange={(next) => onChange({ ...value, cpuLimit: next })}
            />
            <span className={VALUE}>{cpuValueText(value.cpuLimit)}</span>
          </div>
          <Meaning
            aside={
              atDefault ? (
                <span className="shrink-0 text-xs text-muted-foreground">
                  default
                </span>
              ) : (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() =>
                    onChange({ ...value, cpuLimit: DEFAULT_CPU_LIMIT })
                  }
                  className="shrink-0 rounded-sm text-xs text-muted-foreground underline-offset-2 transition-colors hover:text-accent-strong hover:underline focus-visible:text-accent-strong focus-visible:underline focus-visible:outline-none disabled:pointer-events-none"
                >
                  {DEFAULT_CPU_LIMIT} · default
                </button>
              )
            }
          >
            Burst ceiling — idle cores are shared
          </Meaning>
          <Issue text={issues.cpuLimit} />
        </div>
      </Row>
    </>
  );
}
