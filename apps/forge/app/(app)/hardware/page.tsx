"use client";

import { formatBytes } from "@repo/cloud-ui/format";
import { FilterBar } from "@repo/console/filter-bar";
import {
  ConsolePage,
  ConsoleSection,
  ConsoleTitle,
  EmptyLine,
  Figures,
  LoadFailure,
  TABLE_ROW,
} from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import { useUrlState } from "@repo/console/use-url-state";
import type {
  ForgeHardwareDisk,
  ForgeHardwareEvent,
} from "@repo/schemas/cloud";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { Suspense } from "react";
import {
  Ago,
  Dot,
  fillTone,
  MetaList,
  Meter,
  TONE_TEXT,
  type Tone,
} from "@/components/marks";
import {
  type DiskHealth,
  diskHealth,
  diskWearPercent,
  formatPowerOn,
  sensorGroups,
  slotSpeedShortfall,
  temperatureShare,
} from "@/lib/hardware";
import { ALL, agentQuery, hardwareQuery, LIVE_MS } from "@/lib/queries";
import { useQuery } from "@/lib/query";

const HEALTH_TONE: Record<DiskHealth, Tone> = {
  ok: "good",
  attention: "warning",
  failing: "critical",
  unknown: "muted",
};
const HEALTH_LABEL: Record<DiskHealth, string> = {
  ok: "Healthy",
  attention: "Attention",
  failing: "Failing",
  unknown: "No SMART",
};
const KIND_LABEL: Record<ForgeHardwareDisk["kind"], string> = {
  nvme: "NVMe",
  ssd: "SSD",
  hdd: "HDD",
  unknown: "Disk",
};
const EVENT_TONE: Record<ForgeHardwareEvent["kind"], Tone> = {
  added: "good",
  changed: "info",
  removed: "critical",
};

const DISK_ROW =
  "grid min-h-12 grid-cols-[minmax(0,1fr)_5rem_5rem] items-center gap-x-5 md:grid-cols-[minmax(0,1.6fr)_3.5rem_5.5rem_4rem_4.5rem_minmax(0,1fr)_5.5rem]";

function Disks({ disks }: { disks: readonly ForgeHardwareDisk[] }) {
  const url = useUrlState();
  const query = url.get("q");
  const kinds = url.getAll("kind");
  const healths = url.getAll("health");
  const filtered = disks.filter(
    (disk) =>
      (kinds.length === 0 || kinds.includes(disk.kind)) &&
      (healths.length === 0 || healths.includes(diskHealth(disk))) &&
      matchesQuery(query, [
        disk.device,
        disk.model,
        disk.serial,
        disk.firmware,
        ...disk.attention,
      ]),
  );
  const capacity = disks.reduce(
    (sum, disk) => sum + (disk.capacityBytes ?? 0),
    0,
  );

  return (
    <ConsoleSection label="Disks" count={disks.length}>
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search models, serials, findings"
        shown={filtered.length}
        total={disks.length}
        facets={[
          {
            key: "health",
            label: "Health",
            options: (["failing", "attention", "unknown", "ok"] as const)
              .filter((health) =>
                disks.some((disk) => diskHealth(disk) === health),
              )
              .map((health) => ({
                value: health,
                label: HEALTH_LABEL[health],
                icon: <Dot tone={HEALTH_TONE[health]} />,
                hint: disks.filter((disk) => diskHealth(disk) === health)
                  .length,
              })),
            selected: healths,
            onChange: (value) => url.set({ health: value }),
          },
          {
            key: "kind",
            label: "Kind",
            options: (["nvme", "ssd", "hdd", "unknown"] as const)
              .filter((kind) => disks.some((disk) => disk.kind === kind))
              .map((kind) => ({
                value: kind,
                label: KIND_LABEL[kind],
                hint: disks.filter((disk) => disk.kind === kind).length,
              })),
            selected: kinds,
            onChange: (value) => url.set({ kind: value }),
          },
        ]}
      >
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {formatBytes(capacity)}
        </span>
      </FilterBar>
      {filtered.length === 0 ? (
        <EmptyLine
          label={disks.length === 0 ? "No disks reported" : "No matches"}
        />
      ) : (
        <div className="flex flex-col">
          <div
            className={cn(
              DISK_ROW,
              "h-8 min-h-0 border-b text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase",
            )}
          >
            <span>Disk</span>
            <span className="hidden md:block">Kind</span>
            <span className="text-right">Size</span>
            <span className="hidden text-right md:block">Temp</span>
            <span className="hidden text-right md:block">On for</span>
            <span className="hidden md:block">Wear</span>
            <span className="text-right">SMART</span>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {filtered.map((disk) => {
              const health = diskHealth(disk);
              const wear = diskWearPercent(disk);
              return (
                <li key={disk.serial ?? disk.device} className={TABLE_ROW}>
                  <div className={cn(DISK_ROW, "py-2")}>
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Dot
                        tone={HEALTH_TONE[health]}
                        pulse={health === "failing"}
                      />
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate text-[13px] font-medium text-accent-strong">
                          {disk.model ?? disk.device}
                        </span>
                        <span className="truncate font-mono text-[11px] text-muted-foreground">
                          {[disk.device, disk.serial, disk.firmware]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </span>
                    </span>
                    <span className="hidden text-xs text-muted-foreground md:block">
                      {KIND_LABEL[disk.kind]}
                    </span>
                    <span className="text-right font-mono text-xs tabular-nums text-accent-strong">
                      {disk.capacityBytes === null
                        ? "—"
                        : formatBytes(disk.capacityBytes)}
                    </span>
                    <span
                      className={cn(
                        "hidden text-right font-mono text-xs tabular-nums md:block",
                        disk.temperatureCelsius !== null &&
                          disk.temperatureCelsius >=
                            (disk.kind === "hdd" ? 55 : 70)
                          ? "text-status-warning"
                          : "text-muted-foreground",
                      )}
                    >
                      {disk.temperatureCelsius === null
                        ? "—"
                        : `${Math.round(disk.temperatureCelsius)}°`}
                    </span>
                    <span className="hidden text-right font-mono text-xs tabular-nums text-muted-foreground md:block">
                      {formatPowerOn(disk.powerOnHours)}
                    </span>
                    <span className="hidden items-center gap-2.5 md:flex">
                      {wear === null ? (
                        <span className="text-xs text-muted-foreground">—</span>
                      ) : (
                        <>
                          <Meter
                            percent={wear}
                            tone={fillTone(wear, 70, 90)}
                            label={`${disk.device} wear`}
                          />
                          <span className="w-9 shrink-0 text-right font-mono text-xs tabular-nums text-muted-foreground">
                            {Math.round(wear)}%
                          </span>
                        </>
                      )}
                    </span>
                    <span
                      className={cn(
                        "text-right text-[13px]",
                        TONE_TEXT[HEALTH_TONE[health]],
                      )}
                    >
                      {HEALTH_LABEL[health]}
                    </span>
                  </div>
                  {disk.attention.length > 0 ? (
                    <ul className="flex flex-wrap gap-x-3 gap-y-0.5 pb-2 pl-[1.125rem]">
                      {disk.attention.map((reason) => (
                        <li
                          key={reason}
                          className={cn(
                            "font-mono text-[11px]",
                            health === "failing"
                              ? "text-status-critical"
                              : "text-status-warning",
                          )}
                        >
                          {reason}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </ConsoleSection>
  );
}

const SLOT_ROW =
  "grid min-h-10 grid-cols-[6rem_minmax(0,1fr)_5rem] items-center gap-x-5 md:grid-cols-[7rem_5rem_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]";

function Events({ events }: { events: readonly ForgeHardwareEvent[] }) {
  const url = useUrlState();
  const changeKinds = url.getAll("change");
  const parts = url.getAll("part");
  const filtered = events.filter(
    (event) =>
      (changeKinds.length === 0 || changeKinds.includes(event.kind)) &&
      (parts.length === 0 || parts.includes(event.componentKind)),
  );
  const partKinds = [...new Set(events.map((event) => event.componentKind))];
  return (
    <ConsoleSection label="Changes" count={events.length || undefined}>
      {events.length === 0 ? (
        <EmptyLine label="No changes since the first inventory" />
      ) : (
        <>
          <FilterBar
            compact
            query={url.get("cq")}
            onQueryChange={(value) => url.set({ cq: value })}
            placeholder="Search changes"
            shown={filtered.length}
            total={events.length}
            facets={[
              {
                key: "change",
                label: "Change",
                options: (["added", "changed", "removed"] as const).map(
                  (kind) => ({
                    value: kind,
                    label: kind.charAt(0).toUpperCase() + kind.slice(1),
                    icon: <Dot tone={EVENT_TONE[kind]} />,
                    hint: events.filter((event) => event.kind === kind).length,
                  }),
                ),
                selected: changeKinds,
                onChange: (value) => url.set({ change: value }),
              },
              {
                key: "part",
                label: "Part",
                options: partKinds.map((kind) => ({
                  value: kind,
                  label: kind.toUpperCase(),
                  hint: events.filter((event) => event.componentKind === kind)
                    .length,
                })),
                selected: parts,
                onChange: (value) => url.set({ part: value }),
              },
            ]}
          />
          <ol className="flex flex-col divide-y divide-border/60">
            {filtered
              .filter((event) =>
                matchesQuery(url.get("cq"), [
                  event.label,
                  event.detail,
                  event.componentKey,
                ]),
              )
              .map((event) => (
                <li
                  key={event.id}
                  className="flex min-h-10 items-center gap-3 py-1.5"
                >
                  <Dot tone={EVENT_TONE[event.kind]} />
                  <span className="w-16 shrink-0 text-xs text-muted-foreground">
                    {event.kind}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[13px] font-medium text-accent-strong">
                      {event.label}
                    </span>
                    {event.detail && event.detail !== event.label ? (
                      <span className="truncate font-mono text-[11px] text-muted-foreground">
                        {event.detail}
                      </span>
                    ) : null}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    <Ago value={event.at} suffix />
                  </span>
                </li>
              ))}
          </ol>
        </>
      )}
    </ConsoleSection>
  );
}

function HardwareSkeleton() {
  return (
    <ConsolePage>
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-64 w-full" />
    </ConsolePage>
  );
}

function Hardware() {
  const hardware = useQuery(hardwareQuery, ALL, { intervalMs: 60_000 });
  const agent = useQuery(agentQuery, ALL, { intervalMs: LIVE_MS });
  const snapshot = hardware.data?.snapshot ?? null;
  if (!hardware.data) {
    if (hardware.loading) return <HardwareSkeleton />;
    return (
      <ConsolePage>
        <LoadFailure
          error={hardware.error}
          onRetry={() => void hardware.reload()}
        />
      </ConsolePage>
    );
  }
  if (!snapshot) {
    return (
      <ConsolePage>
        <ConsoleTitle title="Hardware" />
        <LoadFailure
          error={hardware.data.error}
          onRetry={() => void hardware.reload()}
        />
      </ConsolePage>
    );
  }

  const { memory, board, bios, cpu } = snapshot;
  const populated = memory.slots.filter((slot) => slot.populated).length;
  const diskAttention = snapshot.disks.filter(
    (disk) => diskHealth(disk) !== "ok",
  ).length;
  const groups = sensorGroups(agent.data?.agent?.host.sensors ?? []);
  const toolProblems = snapshot.tools.filter((tool) => tool.state !== "ok");

  return (
    <ConsolePage>
      <ConsoleTitle
        title="Hardware"
        meta={
          <MetaList
            items={[
              board?.productName ? (
                <span key="board">
                  {[board.manufacturer, board.productName]
                    .filter(Boolean)
                    .join(" ")}
                </span>
              ) : null,
              bios?.version ? (
                <span key="bios">
                  BIOS {bios.version}
                  {bios.releaseDate ? ` (${bios.releaseDate})` : ""}
                </span>
              ) : null,
              <span
                key="collected"
                className={
                  snapshot.stale.stale ? "text-status-warning" : undefined
                }
              >
                collected <Ago value={snapshot.collectedAt} suffix />
              </span>,
            ]}
          />
        }
      >
        {snapshot.stale.stale && snapshot.stale.reason ? (
          <p className="text-xs text-status-warning">{snapshot.stale.reason}</p>
        ) : null}
      </ConsoleTitle>

      <Figures
        figures={[
          {
            label: "CPU",
            value: cpu?.cores
              ? `${cpu.cores}C/${cpu.threads ?? cpu.cores}T`
              : "—",
            detail: cpu?.model ?? undefined,
          },
          {
            label: "Memory",
            value: formatBytes(memory.totalBytes),
            detail: `${populated}/${memory.slots.length} slots${
              memory.maxCapacityBytes
                ? ` · max ${formatBytes(memory.maxCapacityBytes)}`
                : ""
            }`,
            tone: memory.attention.length > 0 ? "warning" : "default",
          },
          {
            label: "Disks",
            value: String(snapshot.disks.length),
            detail:
              diskAttention > 0
                ? `${diskAttention} need a look`
                : "all healthy",
            tone: snapshot.disks.some((disk) => diskHealth(disk) === "failing")
              ? "critical"
              : diskAttention > 0
                ? "warning"
                : "default",
          },
          {
            label: "UPS",
            value:
              snapshot.ups.length === 0
                ? "None"
                : snapshot.ups[0]?.onBattery
                  ? "On battery"
                  : "Online",
            tone:
              snapshot.ups.length === 0
                ? "muted"
                : snapshot.ups.some((ups) => ups.onBattery)
                  ? "critical"
                  : "good",
            detail:
              snapshot.ups[0]?.chargePercent !== null &&
              snapshot.ups[0]?.chargePercent !== undefined
                ? `${snapshot.ups[0].chargePercent}% charge`
                : undefined,
          },
        ]}
      />

      <Disks disks={snapshot.disks} />

      <ConsoleSection
        label="Memory"
        count={`${populated}/${memory.slots.length}`}
      >
        {memory.attention.map((reason) => (
          <p key={reason} className="font-mono text-xs text-status-warning">
            {reason}
          </p>
        ))}
        <ul className="flex flex-col divide-y divide-border/60">
          {memory.slots.map((slot) => {
            const shortfall = slotSpeedShortfall(slot);
            return (
              <li key={slot.locator} className={cn(SLOT_ROW, "py-1.5")}>
                <span className="flex items-center gap-2">
                  <Dot tone={slot.populated ? "good" : "muted"} />
                  <span className="font-mono text-[13px] text-accent-strong">
                    {slot.locator}
                  </span>
                </span>
                {slot.populated ? (
                  <>
                    <span className="hidden font-mono text-xs tabular-nums text-accent-strong md:block">
                      {slot.sizeBytes === null
                        ? "—"
                        : formatBytes(slot.sizeBytes)}
                    </span>
                    <span className="min-w-0 truncate text-xs text-muted-foreground">
                      {[slot.type, slot.formFactor, slot.manufacturer]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                    <span
                      className={cn(
                        "hidden font-mono text-xs tabular-nums md:block",
                        shortfall
                          ? "text-status-warning"
                          : "text-muted-foreground",
                      )}
                    >
                      {slot.configuredSpeedMtps ?? slot.speedMtps ?? "—"}
                      {slot.speedMtps && shortfall
                        ? ` / ${slot.speedMtps}`
                        : ""}{" "}
                      MT/s
                    </span>
                    <span className="hidden min-w-0 truncate font-mono text-[11px] text-muted-foreground md:block">
                      {[slot.partNumber, slot.serial]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </>
                ) : (
                  <span className="text-xs text-muted-foreground/70 md:col-span-4">
                    empty
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </ConsoleSection>

      <div className="grid gap-10 lg:grid-cols-2">
        <ConsoleSection label="Sensors" count={groups.length || undefined}>
          {groups.length === 0 ? (
            <EmptyLine label="No temperature or fan sensors" />
          ) : (
            <div className="flex flex-col gap-5">
              {groups.map((group) => (
                <div key={group.chip} className="flex flex-col gap-2">
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {group.chip}
                  </span>
                  <ul className="flex flex-col gap-2">
                    {group.sensors.map((sensor) => {
                      const share = temperatureShare(sensor);
                      return (
                        <li
                          key={sensor.key}
                          className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_4.5rem] items-center gap-3"
                        >
                          <span className="truncate text-[13px] text-accent-strong">
                            {sensor.label}
                          </span>
                          {sensor.kind === "temperature" && share !== null ? (
                            <Meter
                              percent={share}
                              tone={fillTone(share, 80, 95)}
                              label={`${sensor.label} against its limit`}
                            />
                          ) : (
                            <span />
                          )}
                          <span className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                            {sensor.kind === "temperature"
                              ? `${Math.round(sensor.value)}°C`
                              : `${Math.round(sensor.value)} rpm`}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </ConsoleSection>

        <ConsoleSection
          label="Network interfaces"
          count={snapshot.nics.length || undefined}
        >
          {snapshot.nics.length === 0 ? (
            <EmptyLine label="No physical interfaces" />
          ) : (
            <ul className="flex flex-col divide-y divide-border/60">
              {snapshot.nics.map((nic) => (
                <li
                  key={nic.name}
                  className="flex min-h-10 items-center gap-3 py-1.5"
                >
                  <Dot tone={nic.state === "up" ? "good" : "muted"} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="font-mono text-[13px] text-accent-strong">
                      {nic.name}
                    </span>
                    <span className="truncate font-mono text-[11px] text-muted-foreground">
                      {[nic.driver, nic.macAddress].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                    {nic.speedMbps === null
                      ? (nic.state ?? "—")
                      : nic.speedMbps >= 1000
                        ? `${nic.speedMbps / 1000} Gb/s`
                        : `${nic.speedMbps} Mb/s`}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {snapshot.gpus.length > 0 ? (
            <ul className="flex flex-col gap-1 pt-4">
              {snapshot.gpus.map((gpu) => (
                <li key={gpu.slot} className="text-xs text-muted-foreground">
                  <span className="font-mono">{gpu.slot}</span> {gpu.vendor}{" "}
                  {gpu.model}
                </li>
              ))}
            </ul>
          ) : null}
        </ConsoleSection>
      </div>

      {snapshot.ups.length > 0 ? (
        <ConsoleSection label="UPS" count={snapshot.ups.length}>
          <ul className="flex flex-col divide-y divide-border/60">
            {snapshot.ups.map((ups) => (
              <li key={ups.name} className="flex flex-col gap-1 py-2">
                <span className="flex items-center gap-3">
                  <Dot
                    tone={ups.onBattery ? "critical" : "good"}
                    pulse={ups.onBattery}
                  />
                  <span className="text-[13px] font-medium text-accent-strong">
                    {ups.name}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {[ups.manufacturer, ups.model].filter(Boolean).join(" ")}
                  </span>
                  <span className="flex-1" />
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">
                    {ups.chargePercent ?? "—"}% · {ups.loadPercent ?? "—"}% load
                    ·{" "}
                    {ups.runtimeSeconds === null
                      ? "—"
                      : `${Math.round(ups.runtimeSeconds / 60)} min`}
                  </span>
                </span>
                {ups.attention.map((reason) => (
                  <span
                    key={reason}
                    className="pl-5 font-mono text-[11px] text-status-warning"
                  >
                    {reason}
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </ConsoleSection>
      ) : null}

      <Events events={hardware.data.events} />

      {toolProblems.length > 0 ? (
        <p className="font-mono text-[11px] text-muted-foreground">
          collector:{" "}
          {toolProblems
            .map((tool) =>
              tool.state === "missing"
                ? `${tool.name} missing`
                : `${tool.name} exit ${tool.exitCode}`,
            )
            .join(" · ")}
        </p>
      ) : null}
    </ConsolePage>
  );
}

export default function HardwarePage() {
  return (
    <Suspense fallback={<HardwareSkeleton />}>
      <Hardware />
    </Suspense>
  );
}
