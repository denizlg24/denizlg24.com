"use client";

import { FilterBar } from "@repo/console/filter-bar";
import { InlineEdit } from "@repo/console/inline-edit";
import {
  ConsolePage,
  ConsoleSection,
  ConsoleTitle,
  EmptyLine,
  Facts,
  MetaDot,
  ROW_LINK,
  TABLE_ROW,
} from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import { ChoiceGroup, SettingList, SettingRow } from "@repo/console/settings";
import {
  formatSort,
  parseSort,
  type SortState,
  sortRows,
  toggleSort,
} from "@repo/console/sort";
import { SortHeader } from "@repo/console/sort-header";
import { useUrlState } from "@repo/console/use-url-state";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { Loader2, Play } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { Dot, HealthIcon, healthText } from "@/components/health";
import type { BackupRow, CommandRow } from "@/lib/admin-rows";
import { span } from "@/lib/admin-rows";
import { backupEvidence, formatBytes } from "@/lib/backups";
import { healthLabels } from "@/lib/health";
import { calendarInput } from "@/lib/input";
import type { Health } from "@/lib/model";
import { Ago } from "./ago";
import { backupHref } from "./links";
import { LogBlock } from "./log";
import { type ActionFields, useAdminAction } from "./use-admin-action";

const SORT_KEYS = ["name", "state", "success", "next", "reported"] as const;
type SortKey = (typeof SORT_KEYS)[number];
const DEFAULT_SORT: SortState<SortKey> = { key: "state", desc: false };
const HEALTH_RANK: Record<Health, number> = {
  down: 0,
  degraded: 1,
  unknown: 2,
  maintenance: 3,
  operational: 4,
};
const ROW =
  "grid min-h-10 grid-cols-[minmax(0,1fr)_7rem_3rem] items-center gap-x-4 md:grid-cols-[minmax(0,1.6fr)_9rem_5rem_5rem_minmax(0,1fr)_4rem]";

function hostLabel(backup: BackupRow): string {
  return backup.provider === "dr"
    ? `${backup.profile ?? "?"} · ${backup.job ?? "?"}`
    : "cloud";
}

function stateTone(backup: BackupRow): string {
  return backup.health === "operational"
    ? "text-muted-foreground"
    : healthText[backup.health];
}

export function stripStatus(detail: string | null): string {
  return (
    detail
      ?.split("\n")
      .filter((line) => !line.startsWith("DR_STATUS "))
      .join("\n")
      .trim() ?? ""
  );
}

export function BackupsView({
  backups,
  commands,
}: {
  backups: BackupRow[];
  commands: CommandRow[];
}) {
  const url = useUrlState();
  const query = url.get("q");
  const providers = url.getAll("provider");
  const healths = url.getAll("health");
  const sort = parseSort(url.get("sort"), SORT_KEYS, DEFAULT_SORT);
  const filtered = backups.filter(
    (backup) =>
      (providers.length === 0 || providers.includes(backup.provider)) &&
      (healths.length === 0 || healths.includes(backup.health)) &&
      matchesQuery(query, [
        backup.name,
        backup.id,
        backup.stateLabel,
        backup.verification,
        hostLabel(backup),
      ]),
  );
  const sorted = sortRows(filtered, sort, (backup, key) => {
    switch (key) {
      case "name":
        return backup.name;
      case "state":
        return HEALTH_RANK[backup.health];
      case "success":
        return backup.lastSuccessAt ? Date.parse(backup.lastSuccessAt) : null;
      case "next":
        return backup.nextRunAt ? Date.parse(backup.nextRunAt) : null;
      case "reported":
        return backup.reportedAt ? Date.parse(backup.reportedAt) : null;
    }
  });
  const onSort = (column: SortKey) =>
    url.set({
      sort: formatSort(toggleSort(sort, column, ["success", "reported"])),
    });
  const healthsSeen = (Object.keys(HEALTH_RANK) as Health[]).filter((health) =>
    backups.some((backup) => backup.health === health),
  );

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Backups"
        meta={
          <>
            <span>{backups.length} jobs</span>
            <span>
              ·{" "}
              {
                backups.filter(
                  (backup) =>
                    backup.health === "down" || backup.health === "degraded",
                ).length
              }{" "}
              failing or overdue
            </span>
          </>
        }
      />
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search backups"
        shown={filtered.length}
        total={backups.length}
        facets={[
          {
            key: "provider",
            label: "Provider",
            options: (["cloud", "dr"] as const)
              .filter((provider) =>
                backups.some((backup) => backup.provider === provider),
              )
              .map((provider) => ({
                value: provider,
                label: provider === "cloud" ? "Cloud" : "Recovery",
                hint: backups.filter((backup) => backup.provider === provider)
                  .length,
              })),
            selected: providers,
            onChange: (value) => url.set({ provider: value }),
          },
          {
            key: "health",
            label: "State",
            options: healthsSeen.map((health) => ({
              value: health,
              label: healthLabels[health],
              icon: <Dot status={health} />,
              hint: backups.filter((backup) => backup.health === health).length,
            })),
            selected: healths,
            onChange: (value) => url.set({ health: value }),
          },
        ]}
      />
      {filtered.length === 0 ? (
        <EmptyLine label={backups.length === 0 ? "No backups" : "No matches"} />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 min-h-0 border-b")}>
            <SortHeader column="name" sort={sort} onSort={onSort}>
              Job
            </SortHeader>
            <SortHeader column="state" sort={sort} onSort={onSort}>
              State
            </SortHeader>
            <SortHeader
              column="success"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Success
            </SortHeader>
            <SortHeader
              column="next"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Next
            </SortHeader>
            <span className="hidden text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground md:block">
              Verification
            </span>
            <SortHeader
              column="reported"
              sort={sort}
              onSort={onSort}
              align="end"
            >
              Report
            </SortHeader>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {sorted.map((backup) => (
              <li key={backup.id} className={TABLE_ROW}>
                <div className={cn(ROW, "py-1.5")}>
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Dot status={backup.health} />
                    <span className="flex min-w-0 flex-col">
                      <Link href={backupHref(backup.id)} className={ROW_LINK}>
                        {backup.name}
                      </Link>
                      <span className="truncate font-mono text-[11px] text-muted-foreground">
                        {hostLabel(backup)}
                        {backup.enabled ? "" : " · paused"}
                      </span>
                    </span>
                  </span>
                  <span
                    className={cn("truncate text-[13px]", stateTone(backup))}
                  >
                    {backup.stateLabel}
                  </span>
                  <span className="hidden text-right text-xs text-muted-foreground md:block">
                    <Ago value={backup.lastSuccessAt} />
                  </span>
                  <span className="hidden text-right text-xs text-muted-foreground md:block">
                    <Ago value={backup.nextRunAt} />
                  </span>
                  <span
                    className="hidden truncate text-xs text-muted-foreground md:block"
                    title={backup.verification ?? undefined}
                  >
                    {backup.verification ?? "—"}
                  </span>
                  <span className="text-right text-xs text-muted-foreground">
                    <Ago value={backup.reportedAt || null} />
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      <ConsoleSection
        label="Host commands"
        count={commands.length || undefined}
        className="pt-4"
      >
        <Commands commands={commands} />
      </ConsoleSection>
    </ConsolePage>
  );
}

const COMMAND_ROW =
  "grid min-h-9 grid-cols-[3rem_minmax(0,1fr)_5rem] items-start gap-x-4 py-2 md:grid-cols-[3.5rem_10rem_6rem_6rem_minmax(0,1fr)]";

function commandTone(state: string): string {
  return state === "failed"
    ? "text-status-critical"
    : state === "completed"
      ? "text-muted-foreground"
      : "text-status-warning";
}

function Commands({ commands }: { commands: CommandRow[] }) {
  if (commands.length === 0) return <EmptyLine label="—" />;
  return (
    <div className="flex flex-col">
      <div
        className={cn(
          COMMAND_ROW,
          "h-8 min-h-0 items-center border-b py-0 text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground",
        )}
      >
        <span>When</span>
        <span>Job</span>
        <span className="hidden md:block">Action</span>
        <span className="text-right md:text-left">State</span>
        <span className="hidden md:block">Result</span>
      </div>
      <ul className="flex flex-col divide-y divide-border/60">
        {commands.map((command) => (
          <li key={command.id} className={COMMAND_ROW}>
            <span className="text-xs text-muted-foreground">
              <Ago value={command.createdAt} />
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-mono text-xs text-accent-strong">
                {command.profile} · {command.job}
              </span>
              <span className="truncate text-[11px] text-muted-foreground md:hidden">
                {command.action}
                {command.schedule ? ` · ${command.schedule}` : ""}
              </span>
            </span>
            <span className="hidden truncate text-xs text-foreground md:block">
              {command.action}
              {command.schedule ? (
                <span className="block truncate font-mono text-[11px] text-muted-foreground">
                  {command.schedule}
                  {command.enabled === false ? " · paused" : ""}
                </span>
              ) : null}
            </span>
            <span
              className={cn(
                "text-right text-xs md:text-left",
                commandTone(command.state),
              )}
            >
              {command.state}
            </span>
            <span className="hidden min-w-0 break-words text-xs text-muted-foreground md:block">
              {command.detail ?? "—"}
              <span className="block text-[11px]">{command.actor}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const bytes = (value: number | null | undefined) =>
  value == null ? "—" : formatBytes(value);

function evidenceFacts(backup: BackupRow) {
  const evidence = backupEvidence(backup.detail);
  const verified = evidence.lastVerified;
  const items: { label: string; value: ReactNode }[] = [
    { label: "Phase", value: evidence.phase?.replaceAll("-", " ") ?? "—" },
    { label: "Started", value: <Ago value={backup.startedAt} suffix /> },
    { label: "Finished", value: <Ago value={backup.completedAt} suffix /> },
    {
      label: "Run time",
      value: (
        <span className="tabular-nums">
          {span(
            backup.durationMs ??
              (backup.status === "running" && backup.startedAt
                ? Math.max(0, Date.now() - Date.parse(backup.startedAt))
                : null),
          )}
        </span>
      ),
    },
  ];
  if (backup.job === "r2-sync" || backup.job === "r2-retention") {
    items.push({
      label: "Offsite snapshots",
      value: evidence.snapshotCount ?? "—",
    });
    items.push({
      label: backup.job === "r2-sync" ? "Copied" : "Removed",
      value:
        (backup.job === "r2-sync"
          ? evidence.snapshotsCopied
          : evidence.snapshotsRemoved) ?? "—",
    });
  } else {
    items.push({
      label: "Snapshot data",
      value: bytes(backup.sizeBytes ?? evidence.sizeBytes),
    });
  }
  if (backup.job === "backup") {
    items.push(
      { label: "New data", value: bytes(evidence.newBytes) },
      { label: "Repository", value: bytes(evidence.repositoryBytes) },
      { label: "Expanded restore", value: bytes(evidence.restoredBytes) },
      { label: "Images", value: bytes(evidence.imageBytes) },
    );
    if (backup.profile === "forge")
      items.push({
        label: "Deployments",
        value: evidence.deploymentCount ?? "—",
      });
  }
  if (evidence.capturedAt)
    items.push({
      label: "Recovery point",
      value: <Ago value={evidence.capturedAt} suffix />,
    });
  if (evidence.snapshotId)
    items.push({
      label: "Snapshot",
      value: (
        <span className="break-all font-mono text-xs">
          {evidence.snapshotId}
        </span>
      ),
    });
  if (verified)
    items.push({
      label: "Last verified",
      value: (
        <span>
          <Ago value={verified.completedAt ?? null} suffix />
          {verified.sizeBytes != null
            ? ` · ${formatBytes(verified.sizeBytes)}`
            : ""}
          {verified.snapshotCount != null
            ? ` · ${verified.snapshotCount} offsite`
            : ""}
        </span>
      ),
    });
  items.push({ label: "Verification", value: backup.verification ?? "—" });
  return items;
}

/** Host agents report `systemctl show` output; the editable part is OnCalendar. */
function scheduleValue(schedule: string | null): string {
  if (!schedule) return "";
  const calendar = /OnCalendar=([^;}]+)/.exec(schedule)?.[1];
  return (calendar ?? schedule).trim();
}

function Schedule({
  backup,
  queued,
}: {
  backup: BackupRow;
  queued: CommandRow | null;
}) {
  const { run, commit, pending } = useAdminAction();
  const dr = backup.provider === "dr";
  const schedule = scheduleValue(backup.schedule);
  const mac = backup.profile === "mac";
  const send = (
    schedule: string,
    enabled: boolean,
  ): {
    operation: "dr-command" | "backup-schedule";
    fields: ActionFields;
  } =>
    dr
      ? {
          operation: "dr-command" as const,
          fields: {
            profile: backup.profile ?? "",
            job: backup.job ?? "",
            action: "schedule",
            schedule,
            enabled: String(enabled),
          },
        }
      : {
          operation: "backup-schedule" as const,
          fields: { schedule, enabled: String(enabled) },
        };

  return (
    <SettingList>
      <SettingRow
        label={dr ? (mac ? "Interval" : "Calendar") : "Cron"}
        detail={
          queued ? (
            <span className="text-status-warning">
              {queued.state} · {queued.schedule}
              {queued.enabled === false ? " · paused" : ""}
            </span>
          ) : dr ? (
            mac ? (
              "seconds"
            ) : (
              "systemd, UTC"
            )
          ) : (
            "Cloud scheduler"
          )
        }
      >
        <div className="w-64 max-w-full">
          <InlineEdit
            mono
            label="schedule"
            value={schedule}
            placeholder={
              dr ? (mac ? "86400" : "*-*-* 05:17:00 UTC") : "0 3 * * *"
            }
            validate={(draft) => {
              if (!draft.trim()) return "Required";
              if (dr && mac && !/^\d+$/.test(draft.trim())) return "Seconds";
              if (dr && !calendarInput.safeParse(draft).success)
                return "Invalid characters";
              return draft.length > 100 ? "Too long" : null;
            }}
            onCommit={(next) => {
              const { operation, fields } = send(next.trim(), backup.enabled);
              return commit(operation, backup.id, fields);
            }}
          />
        </div>
      </SettingRow>
      <SettingRow label="Scheduled runs">
        <ChoiceGroup
          name="enabled"
          label="Scheduled runs"
          value={backup.enabled ? "on" : "off"}
          disabled={pending !== null || !schedule}
          options={[
            { value: "on", label: "Enabled" },
            { value: "off", label: "Paused" },
          ]}
          onChange={(value) => {
            const { operation, fields } = send(schedule, value === "on");
            void run(operation, backup.id, fields);
          }}
        />
      </SettingRow>
    </SettingList>
  );
}

const RUN_ROW =
  "grid min-h-9 grid-cols-[minmax(0,1fr)_6rem_4rem] items-center gap-x-4 md:grid-cols-[minmax(0,1fr)_7rem_6rem_7rem_4rem]";

function Runs({ runs }: { runs: BackupRow[] }) {
  const url = useUrlState();
  const selectedId = url.get("run") || runs[0]?.runId || "";
  const selected = runs.find((run) => run.runId === selectedId) ?? null;
  if (runs.length === 0) return <EmptyLine label="No runs" />;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col">
        <div
          className={cn(
            RUN_ROW,
            "h-8 min-h-0 border-b text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground",
          )}
        >
          <span>Run</span>
          <span>Status</span>
          <span className="hidden text-right md:block">Time</span>
          <span className="hidden text-right md:block">Size</span>
          <span className="text-right">When</span>
        </div>
        <ul className="flex flex-col divide-y divide-border/60">
          {runs.map((run) => {
            const active = run.runId === selectedId;
            return (
              <li
                key={run.runId}
                className={cn(TABLE_ROW, active && "bg-surface/70")}
              >
                <div className={RUN_ROW}>
                  <button
                    type="button"
                    aria-pressed={active}
                    onClick={() => url.set({ run: run.runId ?? "" })}
                    className={cn(
                      ROW_LINK,
                      "text-left font-mono text-xs font-normal",
                    )}
                  >
                    {run.runId}
                  </button>
                  <span className={cn("text-[13px]", stateTone(run))}>
                    {run.status}
                  </span>
                  <span className="hidden text-right text-xs tabular-nums text-muted-foreground md:block">
                    {span(run.durationMs)}
                  </span>
                  <span className="hidden text-right text-xs tabular-nums text-muted-foreground md:block">
                    {bytes(run.sizeBytes)}
                  </span>
                  <span className="text-right text-xs text-muted-foreground">
                    <Ago value={run.startedAt} />
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
      {selected ? (
        <LogBlock
          label={selected.runId ?? "run"}
          meta={
            <>
              {selected.status} · <Ago value={selected.startedAt} suffix />
            </>
          }
        >
          {stripStatus(selected.detail) || (
            <span className="text-muted-foreground">—</span>
          )}
        </LogBlock>
      ) : null}
    </div>
  );
}

export function BackupRecord({
  backup,
  runs,
  commands,
}: {
  backup: BackupRow;
  runs: BackupRow[];
  commands: CommandRow[];
}) {
  const { run, pending } = useAdminAction();
  const busy = backup.status === "running" || backup.status === "pending";
  const output = stripStatus(backup.detail);
  return (
    <ConsolePage className="gap-10">
      <ConsoleTitle
        crumbs={[{ href: "/admin/backups", label: "Backups" }]}
        mark={<HealthIcon status={backup.health} />}
        title={backup.name}
        meta={
          <>
            <span>{hostLabel(backup)}</span>
            <MetaDot />
            <span
              className={cn(
                "inline-flex items-center gap-1.5 font-sans",
                stateTone(backup),
              )}
            >
              <Dot status={backup.health} />
              {backup.stateLabel}
            </span>
            <MetaDot />
            <span className="font-sans">
              {backup.enabled ? "enabled" : "paused"}
            </span>
            <MetaDot />
            <span className="font-sans">
              reported <Ago value={backup.reportedAt || null} suffix />
            </span>
          </>
        }
        actions={
          <Button
            size="sm"
            disabled={busy || pending !== null}
            onClick={() =>
              void run(
                backup.provider === "dr" ? "dr-command" : "backup-run",
                backup.id,
                backup.provider === "dr"
                  ? {
                      profile: backup.profile ?? "",
                      job: backup.job ?? "",
                      action: "run",
                    }
                  : {},
              )
            }
          >
            {pending === "dr-command" || pending === "backup-run" ? (
              <Loader2 className="animate-spin" />
            ) : (
              <Play />
            )}
            Run now
          </Button>
        }
      />
      <div className="grid gap-10 lg:grid-cols-2">
        <Facts
          items={[
            {
              label: "Last success",
              value: <Ago value={backup.lastSuccessAt} suffix />,
            },
            {
              label: "Next run",
              value: <Ago value={backup.nextRunAt} suffix />,
            },
            ...evidenceFacts(backup),
          ]}
        />
        <ConsoleSection label="Schedule">
          <Schedule
            backup={backup}
            queued={
              commands.find(
                (command) =>
                  command.action === "schedule" &&
                  (command.state === "queued" || command.state === "claimed"),
              ) ?? null
            }
          />
        </ConsoleSection>
      </div>
      <ConsoleSection label="Output">
        {output ? (
          <LogBlock
            label="latest"
            meta={<Ago value={backup.reportedAt || null} suffix />}
          >
            {output}
          </LogBlock>
        ) : (
          <EmptyLine label="—" />
        )}
      </ConsoleSection>
      <ConsoleSection label="Runs" count={runs.length || undefined}>
        <Runs runs={runs} />
      </ConsoleSection>
      {backup.provider === "dr" ? (
        <ConsoleSection
          label="Host commands"
          count={commands.length || undefined}
        >
          <Commands commands={commands} />
        </ConsoleSection>
      ) : null}
    </ConsolePage>
  );
}
