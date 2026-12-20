"use client";

import { DEFAULT_CPU_LIMIT } from "@repo/schemas/cloud";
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
  withReservation,
} from "@/lib/console/resource-scale";
import {
  isMemoryMajor,
  isWholeCore,
  memoryScaleTop,
  shortMb,
} from "@/lib/console/ruler";
import { deployCapacityQuery } from "@/lib/overview-queries";
import { ALL } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { RulerSlider } from "./ruler-slider";

const CAPACITY_REFRESH_MS = 30_000;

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

const VALUE =
  "shrink-0 font-mono text-xs tabular-nums text-accent-strong sm:w-32 sm:pt-2.5 sm:text-right";
const CONTROL =
  "flex flex-col-reverse gap-1 sm:flex-row sm:items-start sm:gap-4";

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

function CapacityLine({
  share,
  loading,
}: {
  share: CapacityShare;
  loading: boolean;
}) {
  const { allocatableMb, committedMb, freeAfterMb, overMb } = share;
  if (loading) {
    return <p className="text-xs text-muted-foreground tabular-nums">—</p>;
  }
  if (allocatableMb === null || freeAfterMb === null) {
    return (
      <p className="text-xs text-muted-foreground tabular-nums">
        {formatMb(committedMb)} committed · capacity unknown
      </p>
    );
  }
  const over = overMb > 0;
  return (
    <p
      className="text-xs text-muted-foreground tabular-nums"
      aria-live="polite"
    >
      {formatMb(committedMb)} of {formatMb(allocatableMb)} committed ·{" "}
      <span className={cn(over && "text-status-warning")}>
        {over
          ? `${formatMb(overMb)} over`
          : `${formatMb(freeAfterMb)} free after this`}
      </span>
    </p>
  );
}

/**
 * Reservation, ceiling and CPU as ruler sliders, each with one line of what
 * it does. The reservation's ruler runs to the host's capacity with what the
 * other sites hold hatched. `savedReservationMb` is this site's reservation as
 * the host already counts it; null for a site that does not exist yet.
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
  const capacity = useQuery(deployCapacityQuery, ALL, {
    intervalMs: CAPACITY_REFRESH_MS,
  });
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
  const allowed = reservationSteps(value.memoryReservationMb, share.roomMb);
  const reservationScale = reservationSteps(
    value.memoryReservationMb,
    memoryScaleTop(share.allocatableMb),
  );
  const ceilings = ceilingSteps(value.memoryReservationMb, value.memoryLimitMb);
  const cores = cpuSteps(value.cpuLimit);
  const atDefault = value.cpuLimit === DEFAULT_CPU_LIMIT;

  return (
    <>
      <Row
        field="memoryReservationMb"
        label={RESOURCE_LABEL.memoryReservationMb}
      >
        <div className="flex flex-col gap-1">
          <div className={CONTROL}>
            <RulerSlider
              steps={reservationScale}
              allowed={allowed}
              takenFrom={share.roomMb}
              tone={share.overMb > 0 ? "warning" : "accent"}
              value={value.memoryReservationMb}
              label="Memory reservation"
              valueText={formatMb}
              majors={isMemoryMajor}
              format={shortMb}
              disabled={disabled}
              onChange={(next) => onChange(withReservation(value, next))}
            />
            <span className={VALUE}>{formatMb(value.memoryReservationMb)}</span>
          </div>
          <CapacityLine
            share={share}
            loading={capacity.loading && !capacity.error}
          />
          <Meaning>Kept for this site when memory is tight</Meaning>
          <Issue text={issues.memoryReservationMb} />
        </div>
      </Row>

      <Row field="memoryLimitMb" label={RESOURCE_LABEL.memoryLimitMb}>
        <div className="flex flex-col gap-1">
          <div className={CONTROL}>
            <RulerSlider
              steps={ceilings}
              value={ceiling}
              ghost={auto ? ceiling : null}
              label="Memory ceiling"
              valueText={(mb) =>
                auto ? `automatic, ${formatMb(mb)}` : formatMb(mb)
              }
              majors={isMemoryMajor}
              format={shortMb}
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
        <div className="flex flex-col gap-1">
          <div className={CONTROL}>
            <RulerSlider
              steps={cores}
              value={value.cpuLimit}
              label="CPU limit"
              valueText={cpuValueText}
              majors={isWholeCore}
              format={String}
              labelGapPx={40}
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
