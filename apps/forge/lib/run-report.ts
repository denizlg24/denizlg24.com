import { formatBytes, formatDurationMs } from "@repo/cloud-ui/format";
import type { TaskRunMetadata } from "@repo/schemas/cloud";

export type FactTone = "good" | "warning" | "critical" | "muted";

export interface RunFact {
  label: string;
  value: string;
  tone?: FactTone;
  mono?: boolean;
}

export interface RunTable {
  label: string;
  columns: readonly string[];
  rows: string[][];
  /** Rows the report held; `rows` is capped at `RUN_TABLE_ROWS`. */
  total: number;
  tone?: FactTone;
}

export interface RunReport {
  facts: RunFact[];
  tables: RunTable[];
}

export const RUN_TABLE_ROWS = 50;

const yesNo = (value: boolean) => (value ? "yes" : "no");
const count = (value: number) => value.toLocaleString("en-US");
const percent = (value: number) => `${Math.round(value * 10) / 10}%`;

function table(
  label: string,
  columns: readonly string[],
  rows: string[][],
  tone?: FactTone,
): RunTable[] {
  if (rows.length === 0) return [];
  return [
    {
      label,
      columns,
      rows: rows.slice(0, RUN_TABLE_ROWS),
      total: rows.length,
      ...(tone ? { tone } : {}),
    },
  ];
}

function failureFact(failures: number): RunFact {
  return {
    label: "Failures",
    value: count(failures),
    tone: failures > 0 ? "critical" : "muted",
  };
}

/**
 * A run's metadata as facts and small tables, one section per report the run
 * carries. Fields a report does not have produce nothing, so an empty
 * metadata (or null) gives no facts and no tables.
 */
export function runReport(metadata: TaskRunMetadata | null): RunReport {
  const facts: RunFact[] = [];
  const tables: RunTable[] = [];
  if (!metadata) return { facts, tables };

  if (metadata.backupPath !== undefined) {
    facts.push({ label: "Backup", value: metadata.backupPath, mono: true });
  }
  if (metadata.backupSizeBytes !== undefined) {
    facts.push({ label: "Size", value: formatBytes(metadata.backupSizeBytes) });
  }
  if (metadata.filesBackedUp !== undefined) {
    facts.push({ label: "Files", value: count(metadata.filesBackedUp) });
  }
  if (metadata.exitCode !== undefined) {
    facts.push({
      label: "Exit code",
      value: String(metadata.exitCode),
      tone: metadata.exitCode === 0 ? "good" : "critical",
      mono: true,
    });
  }
  const samples: [string, number | undefined][] = [
    ["Samples created", metadata.samplesCreated],
    ["Samples rolled up", metadata.samplesRolledUp],
    ["Samples pruned", metadata.samplesPruned],
    ["Activity pruned", metadata.activityPruned],
  ];
  for (const [label, value] of samples) {
    if (value !== undefined) facts.push({ label, value: count(value) });
  }
  if (metadata.alerts !== undefined) {
    facts.push({
      label: "Alerts",
      value: count(metadata.alerts.length),
      tone: metadata.alerts.length > 0 ? "warning" : "muted",
    });
    tables.push(
      ...table(
        "Alerts",
        ["Alert"],
        metadata.alerts.map((alert) => [alert]),
        "warning",
      ),
    );
  }

  const tiering = metadata.tieringReport;
  if (tiering) {
    const movedBytes = tiering.moved.reduce(
      (sum, move) => sum + move.sizeBytes,
      0,
    );
    facts.push(
      { label: "Dry run", value: yesNo(tiering.dryRun) },
      {
        label: "SSD",
        value: `${percent(tiering.initialSsdUsagePercent)} → ${percent(tiering.finalSsdUsagePercent)}`,
      },
      { label: "Considered", value: count(tiering.considered) },
      {
        label: "Moved",
        value: `${count(tiering.moved.length)} · ${formatBytes(movedBytes)}`,
      },
      { label: "Reconciled", value: count(tiering.reconciledCopies) },
      { label: "Vanished", value: count(tiering.vanished) },
      { label: "Healed", value: count(tiering.healed) },
      {
        label: "Orphaned",
        value: count(tiering.orphaned.length),
        tone: tiering.orphaned.length > 0 ? "warning" : "muted",
      },
      failureFact(tiering.failures.length),
    );
    tables.push(
      ...table(
        "Moved",
        ["File", "Tier", "Reason", "Size"],
        tiering.moved.map((move) => [
          move.filename,
          `${move.from} → ${move.to}`,
          move.reason,
          formatBytes(move.sizeBytes),
        ]),
      ),
      ...table(
        "Orphaned",
        ["File", "Path", "Size"],
        tiering.orphaned.map((orphan) => [
          orphan.filename,
          orphan.path,
          formatBytes(orphan.sizeBytes),
        ]),
        "warning",
      ),
      ...table(
        "Failures",
        ["File", "Error"],
        tiering.failures.map((failure) => [failure.fileId, failure.message]),
        "critical",
      ),
    );
  }

  const namespace = metadata.namespaceTiering;
  if (namespace) {
    if (namespace.blockedBy) {
      facts.push({
        label: "Blocked by",
        value: namespace.blockedBy,
        tone: "critical",
        mono: true,
      });
    }
    facts.push({ label: "Dry run", value: yesNo(namespace.dryRun) });
    if (namespace.ssd) {
      facts.push({
        label: "SSD",
        value: `${percent(namespace.ssd.usagePercent)} · ${formatBytes(namespace.ssd.freeBytes)} free`,
      });
    }
    if (namespace.hdd) {
      facts.push({
        label: "HDD",
        value: `${percent(namespace.hdd.usagePercent)} · ${formatBytes(namespace.hdd.freeBytes)} free`,
      });
    }
    facts.push(
      { label: "Eligible", value: count(namespace.eligible) },
      { label: "On SSD", value: count(namespace.onSsd) },
      ...(namespace.verified === undefined
        ? []
        : [{ label: "Verified", value: count(namespace.verified) }]),
      { label: "To free", value: formatBytes(namespace.bytesToFree) },
      { label: "Planned", value: count(namespace.planned.length) },
      {
        label: "Moved",
        value: count(
          namespace.applied.filter((move) => move.outcome === "moved").length,
        ),
      },
      {
        label: "Quarantined",
        value: count(namespace.quarantined.length),
        tone: namespace.quarantined.length > 0 ? "warning" : "muted",
      },
      failureFact(namespace.failures.length),
    );
    tables.push(
      ...(namespace.applied.length > 0
        ? table(
            "Applied",
            ["Path", "Tier", "Outcome", "Size"],
            namespace.applied.map((move) => [
              move.relativePath,
              `${move.from} → ${move.to}`,
              move.reason ? `${move.outcome}: ${move.reason}` : move.outcome,
              formatBytes(move.sizeBytes),
            ]),
          )
        : table(
            "Planned",
            ["Path", "Tier", "Rule", "Size"],
            namespace.planned.map((plan) => [
              plan.relativePath,
              `${plan.from} → ${plan.to}`,
              plan.planReason ?? "—",
              formatBytes(plan.sizeBytes),
            ]),
          )),
      ...table(
        "Quarantined",
        ["Path", "Reason"],
        namespace.quarantined.map((entry) => [
          entry.relativePath,
          entry.reason,
        ]),
        "warning",
      ),
      ...table(
        "Failures",
        ["Path", "Error"],
        namespace.failures.map((failure) => [
          failure.relativePath,
          failure.message,
        ]),
        "critical",
      ),
    );
  }

  const checksum = metadata.namespaceChecksum;
  if (checksum) {
    if (checksum.blockedBy) {
      facts.push({
        label: "Blocked by",
        value: checksum.blockedBy,
        tone: "critical",
        mono: true,
      });
    }
    facts.push(
      { label: "Dry run", value: yesNo(checksum.dryRun) },
      { label: "Pending", value: count(checksum.pending) },
      {
        label: "Hashed",
        value: `${count(checksum.hashed)} · ${formatBytes(checksum.bytesHashed)}`,
      },
      {
        label: "Remaining",
        value: count(checksum.remaining),
        tone: checksum.remaining > 0 ? "warning" : "good",
      },
      {
        label: "Budget",
        value: checksum.exhausted ? `${checksum.exhausted} exhausted` : "—",
        tone: checksum.exhausted ? "warning" : "muted",
      },
      failureFact(checksum.failures.length),
    );
    tables.push(
      ...table(
        "Skipped",
        ["Path", "Reason"],
        checksum.skipped.map((entry) => [entry.relativePath, entry.reason]),
      ),
      ...table(
        "Failures",
        ["Path", "Error"],
        checksum.failures.map((failure) => [
          failure.relativePath,
          failure.message,
        ]),
        "critical",
      ),
    );
  }

  const scan = metadata.namespaceScan;
  if (scan) {
    facts.push(
      { label: "Generation", value: count(scan.generation), mono: true },
      {
        label: "Complete",
        value: yesNo(scan.complete),
        tone: scan.complete ? "good" : "warning",
      },
      ...(scan.abortReason
        ? [
            {
              label: "Aborted",
              value: scan.abortReason,
              tone: "critical" as const,
            },
          ]
        : []),
      { label: "Folders", value: count(scan.foldersSeen) },
      { label: "Files", value: count(scan.filesSeen) },
      {
        label: "Problems",
        value: count(scan.problemsSeen),
        tone: scan.problemsSeen > 0 ? "warning" : "muted",
      },
      {
        label: "Reap",
        value: `${count(scan.reapPlanned)} planned · ${count(scan.reapWithheld)} withheld · ${scan.reapApplied ? `${count(scan.reapedRows)} reaped` : "not applied"}`,
      },
      { label: "Scan time", value: formatDurationMs(scan.durationMs) },
    );
  }

  const gc = metadata.forgeGc;
  if (gc) {
    facts.push({ label: "Dry run", value: yesNo(gc.dryRun) });
    const agent = gc.agent;
    if (!agent) {
      facts.push({ label: "Agent", value: "unreachable", tone: "critical" });
    } else {
      facts.push(
        {
          label: "Images removed",
          value: `${count(agent.imagesRemoved.length)}${agent.imagesSkipped.length > 0 ? ` · ${count(agent.imagesSkipped.length)} in use` : ""}`,
        },
        {
          label: "Containers removed",
          value: count(agent.containersRemoved.length),
        },
        { label: "Builds removed", value: count(agent.buildsRemoved.length) },
        { label: "Logs removed", value: count(agent.logsRemoved.length) },
        {
          label: "Cache dirs removed",
          value: count(agent.cacheDirsRemoved.length),
        },
        {
          label: "Builder cache",
          value: agent.builderCachePruneSkipped
            ? "skipped, build running"
            : agent.builderCacheReclaimedBytes === null
              ? "—"
              : `${formatBytes(agent.builderCacheReclaimedBytes)} reclaimed`,
        },
      );
      for (const [label, disk] of [
        ["Disk", agent.disk],
        ["Build disk", agent.buildDisk],
      ] as const) {
        if (!disk) continue;
        facts.push(
          disk.error
            ? { label, value: disk.error, tone: "critical" }
            : {
                label,
                value: `${disk.path} · ${disk.usedPercent === null ? "—" : percent(disk.usedPercent)} used${disk.freeBytes === null ? "" : ` · ${formatBytes(disk.freeBytes)} free`}`,
                tone:
                  disk.usedPercent !== null && disk.usedPercent >= 90
                    ? "warning"
                    : undefined,
              },
        );
      }
      tables.push(
        ...table(
          "Images removed",
          ["Image"],
          agent.imagesRemoved.map((image) => [image]),
        ),
      );
    }
    facts.push(
      {
        label: "Deployments interrupted",
        value: count(gc.deploymentsInterrupted.length),
      },
      {
        label: "DNS records removed",
        value: count(gc.dnsRecordsRemoved.length),
      },
      { label: "Domains retired", value: count(gc.domainsRetired.length) },
      {
        label: "Domains timed out",
        value: count(gc.domainsTimedOut.length),
        tone: gc.domainsTimedOut.length > 0 ? "warning" : "muted",
      },
    );
    const failures = [...(agent?.failures ?? []), ...gc.failures];
    facts.push(failureFact(failures.length));
    tables.push(
      ...table(
        "Failures",
        ["Step", "Subject", "Error"],
        failures.map((failure) => [
          failure.step,
          failure.subject,
          failure.error,
        ]),
        "critical",
      ),
    );
  }

  const domains = metadata.domainVerification;
  if (domains) {
    facts.push(
      { label: "Checked", value: count(domains.checked) },
      {
        label: "Activated",
        value: count(domains.activated.length),
        tone: domains.activated.length > 0 ? "good" : "muted",
      },
      {
        label: "Failed",
        value: count(domains.failed.length),
        tone: domains.failed.length > 0 ? "critical" : "muted",
      },
      {
        label: "Republished",
        value: count(domains.republishedTargetIds.length),
      },
      failureFact(domains.failures.length),
    );
    tables.push(
      ...table(
        "Domains",
        ["Domain", "Result"],
        [
          ...domains.activated.map((domain) => [domain, "activated"]),
          ...domains.failed.map((domain) => [domain, "failed"]),
        ],
      ),
      ...table(
        "Failures",
        ["Step", "Subject", "Error"],
        domains.failures.map((failure) => [
          failure.step,
          failure.subject,
          failure.error,
        ]),
        "critical",
      ),
    );
  }

  const thumbnails = metadata.thumbnailBackfill;
  if (thumbnails) {
    facts.push(
      { label: "Scanned", value: count(thumbnails.scanned) },
      { label: "Generated", value: count(thumbnails.generated) },
      { label: "Skipped", value: count(thumbnails.skipped) },
      failureFact(thumbnails.failed),
      {
        label: "Time budget",
        value: thumbnails.timeBudgetExhausted ? "exhausted" : "within",
        tone: thumbnails.timeBudgetExhausted ? "warning" : "muted",
      },
    );
  }

  const thumbnailGc = metadata.thumbnailGc;
  if (thumbnailGc) {
    facts.push(
      { label: "Scanned", value: count(thumbnailGc.scanned) },
      { label: "Removed", value: count(thumbnailGc.removed) },
    );
  }

  const recovery = metadata.forgeRecoveryPublish;
  if (recovery) {
    facts.push(
      { label: "Pending", value: count(recovery.pending) },
      { label: "Published", value: count(recovery.published.length) },
      {
        label: "Deferred",
        value: count(recovery.deferred),
        tone: recovery.deferred > 0 ? "warning" : "muted",
      },
      failureFact(recovery.failures.length),
    );
    tables.push(
      ...table(
        "Published",
        ["Deployment", "Reference"],
        recovery.published.map((entry) => [
          entry.deploymentId,
          entry.reference,
        ]),
      ),
      ...table(
        "Failures",
        ["Step", "Subject", "Error"],
        recovery.failures.map((failure) => [
          failure.step,
          failure.subject,
          failure.error,
        ]),
        "critical",
      ),
    );
  }

  return { facts, tables };
}
