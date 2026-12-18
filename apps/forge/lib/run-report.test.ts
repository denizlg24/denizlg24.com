import { describe, expect, it } from "bun:test";
import type {
  AgentGcReport,
  ForgeGcReport,
  TaskRunMetadata,
  ThumbnailBackfillReport,
} from "@repo/schemas/cloud";

import { RUN_TABLE_ROWS, type RunReport, runReport } from "./run-report";

function agent(overrides: Partial<AgentGcReport> = {}): AgentGcReport {
  return {
    dryRun: false,
    imagesRemoved: ["sha256:aaa", "sha256:bbb"],
    imagesSkipped: [],
    containersRemoved: [],
    buildsRemoved: [],
    logsRemoved: [],
    cacheDirsRemoved: [],
    builderCacheReclaimedBytes: 1024,
    builderCachePruneSkipped: false,
    disk: {
      path: "/",
      totalBytes: 100 * 1024 ** 3,
      freeBytes: 40 * 1024 ** 3,
      usedPercent: 60,
      error: null,
    },
    failures: [],
    ...overrides,
  };
}

function forgeGc(overrides: Partial<ForgeGcReport> = {}): ForgeGcReport {
  return {
    dryRun: false,
    agent: agent(),
    deploymentsInterrupted: [],
    dnsRecordsRemoved: [],
    domainsRetired: [],
    domainsTimedOut: [],
    failures: [],
    ...overrides,
  };
}

function thumbnails(
  overrides: Partial<ThumbnailBackfillReport> = {},
): ThumbnailBackfillReport {
  return {
    scanned: 100,
    generated: 93,
    failed: 0,
    skipped: 7,
    timeBudgetExhausted: false,
    ...overrides,
  };
}

function failureTables(report: RunReport) {
  return report.tables.filter(
    (table) =>
      table.columns.length === 3 &&
      table.columns[0] === "Step" &&
      table.columns[1] === "Subject" &&
      table.columns[2] === "Error",
  );
}

describe("runReport", () => {
  it("is empty for null metadata", () => {
    expect(runReport(null)).toEqual({ facts: [], tables: [] });
  });

  it("is empty for empty metadata", () => {
    expect(runReport({})).toEqual({ facts: [], tables: [] });
  });

  it("gives one fact per present scalar field except the run duration", () => {
    const metadata: TaskRunMetadata = {
      backupPath: "/backups/pg/2025-12-11.dump",
      backupSizeBytes: 1_048_576,
      durationMs: 1_500,
      filesBackedUp: 12,
      samplesCreated: 5,
      exitCode: 0,
    };
    const report = runReport(metadata);
    expect(report.facts).toHaveLength(5);
    expect(report.tables).toEqual([]);
  });

  it("gives a single fact for a lone field", () => {
    expect(runReport({ filesBackedUp: 12 }).facts).toHaveLength(1);
  });

  it("gives no fact for the run duration, which the run row already shows", () => {
    expect(runReport({ durationMs: 2_000 })).toEqual({ facts: [], tables: [] });
  });

  it("tones a zero exit code good", () => {
    const { facts } = runReport({ exitCode: 0 });
    expect(facts).toHaveLength(1);
    expect(facts[0]?.label).toBe("Exit code");
    expect(facts[0]?.tone).toBe("good");
  });

  it("tones a non-zero exit code critical", () => {
    for (const exitCode of [1, 2, 137, -1]) {
      const { facts } = runReport({ exitCode });
      expect(facts[0]?.label).toBe("Exit code");
      expect(facts[0]?.tone).toBe("critical");
      expect(facts[0]?.value).toContain(String(Math.abs(exitCode)));
    }
  });

  it("tones a positive failure count critical", () => {
    const { facts } = runReport({
      thumbnailBackfill: thumbnails({ generated: 90, failed: 3 }),
    });
    const failed = facts.filter((fact) => /fail/i.test(fact.label));
    expect(failed).toHaveLength(1);
    expect(failed[0]?.value).toContain("3");
    expect(failed[0]?.tone).toBe("critical");
  });

  it("tones a zero failure count muted", () => {
    const { facts } = runReport({
      thumbnailBackfill: thumbnails({ failed: 0 }),
    });
    const failed = facts.filter((fact) => /fail/i.test(fact.label));
    expect(failed).toHaveLength(1);
    expect(failed[0]?.tone).toBe("muted");
    expect(facts.some((fact) => fact.tone === "critical")).toBe(false);
  });

  it("reports an unreachable agent and no image facts when the agent is null", () => {
    const { facts } = runReport({ forgeGc: forgeGc({ agent: null }) });
    const agentFacts = facts.filter((fact) => fact.label === "Agent");
    expect(agentFacts).toHaveLength(1);
    expect(agentFacts[0]?.value).toBe("unreachable");
    expect(agentFacts[0]?.tone).toBe("critical");
    expect(facts.some((fact) => /image/i.test(fact.label))).toBe(false);
  });

  it("does not call a reachable agent unreachable", () => {
    const { facts } = runReport({ forgeGc: forgeGc() });
    expect(
      facts.some(
        (fact) => fact.label === "Agent" && fact.value === "unreachable",
      ),
    ).toBe(false);
    expect(facts.some((fact) => /image/i.test(fact.label))).toBe(true);
  });

  it("merges agent and report failures into one Step / Subject / Error table", () => {
    const report = runReport({
      forgeGc: forgeGc({
        agent: agent({
          failures: [
            { step: "image_rm", subject: "sha256:ccc", error: "in use" },
          ],
        }),
        failures: [
          { step: "dns", subject: "old.denizlg24.com", error: "timeout" },
          { step: "domain", subject: "x.example.com", error: "refused" },
        ],
      }),
    });
    const tables = failureTables(report);
    expect(tables).toHaveLength(1);
    const [table] = tables;
    expect(table?.total).toBe(3);
    const rows = [...(table?.rows ?? [])].sort((a, b) =>
      a.join("|").localeCompare(b.join("|")),
    );
    expect(rows).toEqual([
      ["dns", "old.denizlg24.com", "timeout"],
      ["domain", "x.example.com", "refused"],
      ["image_rm", "sha256:ccc", "in use"],
    ]);
  });

  it("omits tables that would be empty", () => {
    const report = runReport({
      forgeGc: forgeGc({ agent: agent({ imagesRemoved: [] }) }),
    });
    expect(failureTables(report)).toEqual([]);
    for (const table of report.tables) {
      expect(table.rows.length).toBeGreaterThan(0);
      expect(table.total).toBeGreaterThan(0);
    }
  });

  it("omits empty tables when the agent is unreachable", () => {
    const report = runReport({ forgeGc: forgeGc({ agent: null }) });
    expect(report.tables).toEqual([]);
  });

  it("caps table rows at 50 and keeps the full count", () => {
    expect(RUN_TABLE_ROWS).toBe(50);
    const failures = Array.from({ length: 60 }, (_, i) => ({
      step: "dns",
      subject: `host-${i}.denizlg24.com`,
      error: "timeout",
    }));
    const tables = failureTables(runReport({ forgeGc: forgeGc({ failures }) }));
    expect(tables).toHaveLength(1);
    expect(tables[0]?.rows).toHaveLength(50);
    expect(tables[0]?.total).toBe(60);
  });

  it("does not cap a table at exactly 50 rows", () => {
    const failures = Array.from({ length: 50 }, (_, i) => ({
      step: "dns",
      subject: `host-${i}.denizlg24.com`,
      error: "timeout",
    }));
    const tables = failureTables(runReport({ forgeGc: forgeGc({ failures }) }));
    expect(tables[0]?.rows).toHaveLength(50);
    expect(tables[0]?.total).toBe(50);
  });

  it("caps every table it builds", () => {
    const imagesRemoved = Array.from({ length: 75 }, (_, i) => `sha256:${i}`);
    const report = runReport({
      forgeGc: forgeGc({ agent: agent({ imagesRemoved }) }),
    });
    for (const table of report.tables) {
      expect(table.rows.length).toBeLessThanOrEqual(50);
      expect(table.total).toBeGreaterThanOrEqual(table.rows.length);
    }
  });

  it("puts one cell per column in every row", () => {
    const report = runReport({
      forgeGc: forgeGc({
        failures: [{ step: "dns", subject: "a", error: "b" }],
        dnsRecordsRemoved: ["a.denizlg24.com"],
      }),
    });
    for (const table of report.tables) {
      for (const row of table.rows)
        expect(row).toHaveLength(table.columns.length);
    }
  });
});
