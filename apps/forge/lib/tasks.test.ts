import { describe, expect, it } from "bun:test";
import {
  type SafeScheduledTask,
  type SafeTaskRun,
  TASK_CONFIG_SCHEMAS,
  TASK_TYPES,
  type TaskConfig,
  type TaskRunStatus,
  type TaskType,
} from "@repo/schemas/cloud";
import type { z } from "zod";

import {
  type ConfigDraft,
  checkTaskConfig,
  DEFAULT_SOURCE_PATHS,
  DISRUPTIVE_TASK_TYPES,
  defaultTaskConfig,
  draftFromConfig,
  durationInput,
  fieldNumberInput,
  isActive,
  isListedTask,
  isTaskType,
  latestRunByTask,
  parseDuration,
  parseEnvLine,
  parseFieldNumber,
  parseSize,
  runDurationMs,
  runOutcome,
  sizeInput,
  suggestTaskName,
  TASK_TYPE_META,
  taskConfigFields,
  taskSortValue,
  withConfigValue,
} from "./tasks";

const TASK_A = "00000000-0000-4000-8000-00000000000a";
const TASK_B = "00000000-0000-4000-8000-00000000000b";
const USER = "00000000-0000-4000-8000-0000000000ff";

let runCounter = 0;
function run(overrides: Partial<SafeTaskRun> = {}): SafeTaskRun {
  runCounter += 1;
  return {
    id: `00000000-0000-4000-8000-${String(runCounter).padStart(12, "0")}`,
    taskId: TASK_A,
    status: "completed",
    startedAt: "2025-12-11T03:00:00.000Z",
    completedAt: "2025-12-11T03:01:30.000Z",
    output: null,
    error: null,
    metadata: null,
    failureNotifiedAt: null,
    createdAt: "2025-12-11T02:59:59.000Z",
    ...overrides,
  };
}

function task(overrides: Partial<SafeScheduledTask> = {}): SafeScheduledTask {
  return {
    id: TASK_A,
    name: "Nightly GC",
    type: "forge_gc",
    cronExpression: "0 3 * * *",
    scheduledAt: null,
    nextRunAt: "2025-12-12T03:00:00.000Z",
    config: {},
    enabled: true,
    createdBy: USER,
    createdAt: "2025-12-01T00:00:00.000Z",
    updatedAt: "2025-12-01T00:00:00.000Z",
    ...overrides,
  };
}

const KB = 1024;
const MB = 1024 ** 2;
const GB = 1024 ** 3;
const TB = 1024 ** 4;

describe("suggestTaskName", () => {
  it("uses the type's label when nothing is taken", () => {
    expect(suggestTaskName("forge_gc", [])).toBe("Forge GC");
  });

  it("uses each type's own label when nothing is taken", () => {
    for (const type of TASK_TYPES) {
      expect(suggestTaskName(type, [])).toBe(TASK_TYPE_META[type].label);
    }
  });

  it("numbers the label 2 when the label is taken", () => {
    expect(suggestTaskName("forge_gc", ["Forge GC"])).toBe("Forge GC 2");
  });

  it("treats taken names as trimmed and case-insensitive", () => {
    expect(suggestTaskName("forge_gc", ["  forge gc  "])).toBe("Forge GC 2");
    expect(suggestTaskName("forge_gc", ["FORGE GC", " forge gc 2"])).toBe(
      "Forge GC 3",
    );
  });

  it("picks the first free number, not one past the highest", () => {
    expect(suggestTaskName("forge_gc", ["Forge GC", "Forge GC 3"])).toBe(
      "Forge GC 2",
    );
  });

  it("keeps counting past consecutive taken numbers", () => {
    expect(
      suggestTaskName("forge_gc", ["Forge GC", "Forge GC 2", "Forge GC 3"]),
    ).toBe("Forge GC 4");
  });

  it("returns the bare label when only a numbered variant is taken", () => {
    expect(suggestTaskName("forge_gc", ["Forge GC 2"])).toBe("Forge GC");
  });

  it("ignores names of other types", () => {
    const other = TASK_TYPE_META.backup_postgres.label;
    expect(suggestTaskName("forge_gc", [other])).toBe("Forge GC");
  });
});

describe("isTaskType", () => {
  it("accepts every member of TASK_TYPES", () => {
    for (const type of TASK_TYPES) expect(isTaskType(type)).toBe(true);
  });

  it("rejects near misses", () => {
    expect(isTaskType("Forge_gc")).toBe(false);
    expect(isTaskType(" forge_gc")).toBe(false);
    expect(isTaskType("forge_gc ")).toBe(false);
    expect(isTaskType("forge")).toBe(false);
    expect(isTaskType("")).toBe(false);
  });

  it("rejects object prototype keys", () => {
    expect(isTaskType("toString")).toBe(false);
    expect(isTaskType("constructor")).toBe(false);
    expect(isTaskType("__proto__")).toBe(false);
    expect(isTaskType("hasOwnProperty")).toBe(false);
  });
});

describe("runOutcome", () => {
  it("is never for a task with no run", () => {
    expect(runOutcome(undefined)).toBe("never");
  });

  it("is the run's status otherwise", () => {
    const statuses: TaskRunStatus[] = [
      "pending",
      "running",
      "completed",
      "failed",
    ];
    for (const status of statuses) {
      expect(runOutcome(run({ status }))).toBe(status);
    }
  });
});

describe("runDurationMs", () => {
  const start = "2025-12-11T03:00:00.000Z";
  const startMs = Date.parse(start);

  it("is null before the run starts", () => {
    expect(
      runDurationMs(
        run({ status: "pending", startedAt: null, completedAt: null }),
        startMs,
      ),
    ).toBeNull();
  });

  it("measures start to completion", () => {
    expect(
      runDurationMs(
        run({ startedAt: start, completedAt: "2025-12-11T03:01:30.000Z" }),
        startMs + 999_999,
      ),
    ).toBe(90_000);
  });

  it("measures start to now while running", () => {
    expect(
      runDurationMs(
        run({ status: "running", startedAt: start, completedAt: null }),
        startMs + 5_000,
      ),
    ).toBe(5_000);
  });

  it("measures across timezone offsets as instants", () => {
    expect(
      runDurationMs(
        run({
          startedAt: "2025-12-11T04:00:00.000+01:00",
          completedAt: "2025-12-11T03:00:02.000Z",
        }),
        0,
      ),
    ).toBe(2_000);
  });

  it("floors at zero when completion precedes the start", () => {
    expect(
      runDurationMs(
        run({ startedAt: start, completedAt: "2025-12-11T02:59:00.000Z" }),
        startMs,
      ),
    ).toBe(0);
  });

  it("floors at zero when now precedes the start of a running run", () => {
    expect(
      runDurationMs(
        run({ status: "running", startedAt: start, completedAt: null }),
        startMs - 10_000,
      ),
    ).toBe(0);
  });

  it("is null when the start is unparseable", () => {
    expect(runDurationMs(run({ startedAt: "not a date" }), startMs)).toBeNull();
  });

  it("is null when the completion is unparseable", () => {
    expect(
      runDurationMs(run({ startedAt: start, completedAt: "nope" }), startMs),
    ).toBeNull();
  });
});

describe("isActive", () => {
  it("is true for pending and running runs", () => {
    expect(isActive(run({ status: "pending" }))).toBe(true);
    expect(isActive(run({ status: "running" }))).toBe(true);
  });

  it("is false for finished runs and for no run", () => {
    expect(isActive(run({ status: "completed" }))).toBe(false);
    expect(isActive(run({ status: "failed" }))).toBe(false);
    expect(isActive(undefined)).toBe(false);
  });
});

describe("isListedTask", () => {
  const RUNS: Array<SafeTaskRun | undefined> = [
    undefined,
    run({ status: "pending", startedAt: null, completedAt: null }),
    run({ status: "running", completedAt: null }),
    run({ status: "completed" }),
    run({ status: "failed", error: "boom" }),
  ];

  function oneOff(enabled: boolean): SafeScheduledTask {
    return task({
      cronExpression: null,
      scheduledAt: "2025-12-12T03:00:00.000Z",
      nextRunAt: enabled ? "2025-12-12T03:00:00.000Z" : null,
      enabled,
    });
  }

  it("always lists a task with a cron expression", () => {
    for (const enabled of [true, false]) {
      for (const latest of RUNS) {
        expect(isListedTask(task({ enabled }), latest)).toBe(true);
      }
    }
  });

  it("lists a one-off task while it is enabled, whatever its last run", () => {
    for (const latest of RUNS) {
      expect(isListedTask(oneOff(true), latest)).toBe(true);
    }
  });

  it("lists a disabled one-off task while its run is pending or running", () => {
    expect(isListedTask(oneOff(false), run({ status: "pending" }))).toBe(true);
    expect(isListedTask(oneOff(false), run({ status: "running" }))).toBe(true);
  });

  it("drops a disabled one-off task once its run finished", () => {
    expect(isListedTask(oneOff(false), run({ status: "completed" }))).toBe(
      false,
    );
    expect(isListedTask(oneOff(false), run({ status: "failed" }))).toBe(false);
  });

  it("drops a disabled one-off task that has no run", () => {
    expect(isListedTask(oneOff(false), undefined)).toBe(false);
  });
});

describe("latestRunByTask", () => {
  it("is empty for no runs", () => {
    expect(latestRunByTask([]).size).toBe(0);
  });

  it("keeps the run with the greatest createdAt per task", () => {
    const a1 = run({ taskId: TASK_A, createdAt: "2025-12-01T00:00:00.000Z" });
    const a3 = run({ taskId: TASK_A, createdAt: "2025-12-03T00:00:00.000Z" });
    const a2 = run({ taskId: TASK_A, createdAt: "2025-12-02T00:00:00.000Z" });
    const b1 = run({ taskId: TASK_B, createdAt: "2025-11-01T00:00:00.000Z" });
    const map = latestRunByTask([a1, a3, b1, a2]);
    expect(map.size).toBe(2);
    expect(map.get(TASK_A)).toBe(a3);
    expect(map.get(TASK_B)).toBe(b1);
  });

  it("does not depend on input order", () => {
    const a1 = run({ taskId: TASK_A, createdAt: "2025-12-01T00:00:00.000Z" });
    const a2 = run({ taskId: TASK_A, createdAt: "2025-12-02T00:00:00.000Z" });
    expect(latestRunByTask([a1, a2]).get(TASK_A)).toBe(a2);
    expect(latestRunByTask([a2, a1]).get(TASK_A)).toBe(a2);
  });

  it("compares createdAt as instants across offsets", () => {
    const earlier = run({
      taskId: TASK_A,
      createdAt: "2025-12-02T05:00:00.000+05:00",
    });
    const later = run({
      taskId: TASK_A,
      createdAt: "2025-12-02T01:00:00.000Z",
    });
    expect(latestRunByTask([earlier, later]).get(TASK_A)).toBe(later);
    expect(latestRunByTask([later, earlier]).get(TASK_A)).toBe(later);
  });
});

describe("taskSortValue", () => {
  const now = Date.parse("2025-12-11T12:00:00.000Z");

  it("sorts names case-insensitively", () => {
    expect(
      taskSortValue(task({ name: "Nightly GC" }), undefined, "name", now),
    ).toBe("nightly gc");
  });

  it("sorts types by label, then lowercased name", () => {
    expect(
      taskSortValue(
        task({ type: "forge_gc", name: "Nightly GC" }),
        undefined,
        "type",
        now,
      ),
    ).toBe(`${TASK_TYPE_META.forge_gc.label}\u0000nightly gc`);
  });

  it("sorts next by the parsed next run", () => {
    expect(
      taskSortValue(
        task({ nextRunAt: "2025-12-12T03:00:00.000Z" }),
        undefined,
        "next",
        now,
      ),
    ).toBe(Date.parse("2025-12-12T03:00:00.000Z"));
  });

  it("has no next value for a disabled task", () => {
    expect(
      taskSortValue(
        task({ enabled: false, nextRunAt: "2025-12-12T03:00:00.000Z" }),
        undefined,
        "next",
        now,
      ),
    ).toBeNull();
  });

  it("has no next value without a next run", () => {
    expect(
      taskSortValue(task({ nextRunAt: null }), undefined, "next", now),
    ).toBeNull();
  });

  it("sorts last by the run's start", () => {
    const r = run({ startedAt: "2025-12-11T03:00:00.000Z" });
    expect(taskSortValue(task(), r, "last", now)).toBe(
      Date.parse("2025-12-11T03:00:00.000Z"),
    );
  });

  it("sorts last by the run's creation when it never started", () => {
    const r = run({
      status: "pending",
      startedAt: null,
      completedAt: null,
      createdAt: "2025-12-11T11:00:00.000Z",
    });
    expect(taskSortValue(task(), r, "last", now)).toBe(
      Date.parse("2025-12-11T11:00:00.000Z"),
    );
  });

  it("has no last value without a run", () => {
    expect(taskSortValue(task(), undefined, "last", now)).toBeNull();
  });

  it("sorts duration by the run's duration", () => {
    const finished = run({
      startedAt: "2025-12-11T03:00:00.000Z",
      completedAt: "2025-12-11T03:01:30.000Z",
    });
    expect(taskSortValue(task(), finished, "duration", now)).toBe(90_000);
    const running = run({
      status: "running",
      startedAt: "2025-12-11T11:59:00.000Z",
      completedAt: null,
    });
    expect(taskSortValue(task(), running, "duration", now)).toBe(60_000);
  });

  it("has no duration without a run", () => {
    expect(taskSortValue(task(), undefined, "duration", now)).toBeNull();
  });

  it("sorts enabled tasks before disabled ones", () => {
    expect(
      taskSortValue(task({ enabled: true }), undefined, "enabled", now),
    ).toBe(0);
    expect(
      taskSortValue(task({ enabled: false }), undefined, "enabled", now),
    ).toBe(1);
  });
});

function shapeEntries(type: TaskType): Array<[string, z.ZodType]> {
  const entries: Array<[string, z.ZodType]> = Object.entries(
    TASK_CONFIG_SCHEMAS[type].shape,
  );
  return entries;
}

function schemaDefault(schema: z.ZodType): unknown {
  const parsed = schema.safeParse(undefined);
  return parsed.success ? parsed.data : undefined;
}

describe("taskConfigFields", () => {
  it("lists one field per schema key, in schema order, for every type", () => {
    for (const type of TASK_TYPES) {
      const keys: string[] = taskConfigFields(type).map((f) => f.key);
      expect(keys).toEqual(shapeEntries(type).map(([key]) => key));
    }
  });

  it("carries each field's schema default", () => {
    for (const type of TASK_TYPES) {
      const fields = taskConfigFields(type);
      for (const [key, schema] of shapeEntries(type)) {
        const field = fields.find((f) => f.key === key);
        const actual: unknown = field?.defaultValue;
        expect(actual).toEqual(schemaDefault(schema));
      }
    }
  });

  it("has no fields for reboot_server and thumbnail_gc", () => {
    expect(taskConfigFields("reboot_server")).toEqual([]);
    expect(taskConfigFields("thumbnail_gc")).toEqual([]);
  });

  it("describes forge_gc's image retention as a bounded integer defaulting to 1", () => {
    const [first] = taskConfigFields("forge_gc");
    expect(first?.key).toBe("imageRetention");
    expect(first?.kind).toBe("number");
    expect(first?.defaultValue).toBe(1);
    expect(first?.integer).toBe(true);
    expect(first?.min).toBe(1);
    expect(first?.max).toBe(50);
    expect(first?.format).toBeNull();
    expect(first?.path).toBe(false);
  });

  it("describes forge_gc's dry run as a boolean defaulting to false", () => {
    const dryRun = taskConfigFields("forge_gc").find((f) => f.key === "dryRun");
    expect(dryRun?.kind).toBe("boolean");
    expect(dryRun?.defaultValue).toBe(false);
  });

  it("marks a non-integer number as not integer", () => {
    const disk = taskConfigFields("forge_gc").find(
      (f) => f.key === "diskLowPercent",
    );
    expect(disk?.kind).toBe("number");
    expect(disk?.integer).toBe(false);
    expect(disk?.min).toBe(1);
    expect(disk?.max).toBe(99);
    expect(disk?.defaultValue).toBe(15);
  });

  it("reads byte fields in bytes", () => {
    const minSize = taskConfigFields("tiering_pass").find(
      (f) => f.key === "minSizeBytes",
    );
    expect(minSize?.format).toBe("bytes");
    expect(minSize?.integer).toBe(true);
    expect(minSize?.min).toBe(0);
    expect(minSize?.max).toBeNull();
    expect(minSize?.optional).toBe(true);

    const maxBytes = taskConfigFields("namespace_checksum").find(
      (f) => f.key === "maxBytes",
    );
    expect(maxBytes?.format).toBe("bytes");
    expect(maxBytes?.min).toBe(1);
    expect(maxBytes?.max).toBe(64 * TB);
    expect(maxBytes?.defaultValue).toBe(512 * GB);
  });

  it("reads timeoutMs in milliseconds", () => {
    const timeout = taskConfigFields("run_command").find(
      (f) => f.key === "timeoutMs",
    );
    expect(timeout?.format).toBe("ms");
    expect(timeout?.kind).toBe("number");
    expect(timeout?.integer).toBe(true);
    expect(timeout?.min).toBe(1_000);
    expect(timeout?.max).toBe(6 * 60 * 60 * 1_000);
    expect(timeout?.defaultValue).toBe(600_000);
  });

  it("gives no format to other fields", () => {
    for (const type of TASK_TYPES) {
      for (const field of taskConfigFields(type)) {
        if (field.key === "minSizeBytes" || field.key === "maxBytes") continue;
        if (field.key === "timeoutMs") continue;
        expect(field.format).toBeNull();
      }
    }
  });

  it("marks exactly the path fields as paths", () => {
    const pathKeys = new Set([
      "sourcePaths",
      "ssdStoragePath",
      "hddStoragePath",
      "cwd",
    ]);
    for (const type of TASK_TYPES) {
      for (const field of taskConfigFields(type)) {
        expect(field.path).toBe(pathKeys.has(field.key));
      }
    }
  });

  it("gives each field its kind", () => {
    const run = taskConfigFields("run_command");
    const kinds = Object.fromEntries(run.map((f) => [f.key, f.kind]));
    expect(kinds).toEqual({
      command: "string",
      args: "list",
      cwd: "string",
      env: "record",
      timeoutMs: "number",
    });
    const sourcePaths = taskConfigFields("backup_files").find(
      (f) => f.key === "sourcePaths",
    );
    expect(sourcePaths?.kind).toBe("list");
    const containers = taskConfigFields("restart_container");
    expect(containers.map((f) => f.kind)).toEqual(["list"]);
  });

  it("marks optional fields optional and required fields not", () => {
    const run = taskConfigFields("run_command");
    expect(run.find((f) => f.key === "command")?.optional).toBe(false);
    expect(run.find((f) => f.key === "cwd")?.optional).toBe(true);
    expect(run.find((f) => f.key === "env")?.optional).toBe(true);
    expect(taskConfigFields("restart_container")[0]?.optional).toBe(false);
    const ssd = taskConfigFields("tiering_pass").find(
      (f) => f.key === "ssdStoragePath",
    );
    expect(ssd?.optional).toBe(true);
    expect(ssd?.kind).toBe("string");
  });

  it("has no default for a field without one", () => {
    const command = taskConfigFields("run_command").find(
      (f) => f.key === "command",
    );
    expect(command?.defaultValue).toBeUndefined();
  });
});

describe("defaultTaskConfig", () => {
  it("fills every forge_gc default", () => {
    expect(defaultTaskConfig("forge_gc")).toEqual({
      imageRetention: 1,
      logRetentionDays: 30,
      buildCacheMaxMb: 2_048,
      buildCacheMaxAgeDays: 14,
      builderPruneHours: 72,
      diskLowPercent: 15,
      dryRun: false,
    });
  });

  it("fills the checksum budgets", () => {
    expect(defaultTaskConfig("namespace_checksum")).toEqual({
      dryRun: false,
      maxFiles: 20_000,
      maxBytes: 512 * GB,
      timeBudgetMinutes: 90,
    });
  });

  it("gives file backups the default source paths", () => {
    expect(defaultTaskConfig("backup_files")).toEqual({
      retentionCount: 7,
      compress: true,
      sourcePaths: ["/data/ssd", "/data/hdd"],
    });
    expect(defaultTaskConfig("backup_all")).toEqual({
      retentionCount: 7,
      compress: true,
      sourcePaths: ["/data/ssd", "/data/hdd"],
    });
  });

  it("does not add source paths where the type has none", () => {
    expect(defaultTaskConfig("backup_postgres")).toEqual({ retentionCount: 7 });
    expect(defaultTaskConfig("backup_mongodb")).toEqual({ retentionCount: 7 });
  });

  it("hands out a fresh source path list each time", () => {
    const first = defaultTaskConfig("backup_files");
    const paths = first.sourcePaths;
    if (Array.isArray(paths)) paths.push("/elsewhere");
    expect(defaultTaskConfig("backup_files").sourcePaths).toEqual([
      "/data/ssd",
      "/data/hdd",
    ]);
    expect([...DEFAULT_SOURCE_PATHS]).toEqual(["/data/ssd", "/data/hdd"]);
  });

  it("starts run_command on uptime", () => {
    expect(defaultTaskConfig("run_command")).toEqual({
      command: "uptime",
      args: [],
      timeoutMs: 600_000,
    });
  });

  it("is empty for restart_container and reboot_server", () => {
    expect(defaultTaskConfig("restart_container")).toEqual({});
    expect(defaultTaskConfig("reboot_server")).toEqual({});
  });

  it("gives tiering_pass only its dry-run default without a prefill", () => {
    expect(defaultTaskConfig("tiering_pass")).toEqual({ dryRun: false });
  });

  it("fills tiering_pass fields that have no default from the prefill", () => {
    expect(
      defaultTaskConfig("tiering_pass", {
        tiering: {
          dryRun: true,
          ssdStoragePath: "/mnt/ssd",
          hddStoragePath: "/mnt/hdd",
          highWatermarkPercent: 85,
          targetWatermarkPercent: 70,
          minAgeDays: 30,
          minSizeBytes: MB,
          batchCap: 200,
        },
      }),
    ).toEqual({
      dryRun: false,
      ssdStoragePath: "/mnt/ssd",
      hddStoragePath: "/mnt/hdd",
      highWatermarkPercent: 85,
      targetWatermarkPercent: 70,
      minAgeDays: 30,
      minSizeBytes: MB,
      batchCap: 200,
    });
  });

  it("ignores prefill keys the tiering_pass schema lacks", () => {
    const config = defaultTaskConfig("tiering_pass", {
      tiering: { retentionCount: 3, highWatermarkPercent: 85 },
    });
    expect(config).toEqual({ dryRun: false, highWatermarkPercent: 85 });
    expect("retentionCount" in config).toBe(false);
  });

  it("uses the tiering prefill for tiering_pass only", () => {
    expect(
      defaultTaskConfig("namespace_tiering", {
        tiering: { highWatermarkPercent: 85, batchCap: 200 },
      }),
    ).toEqual({ dryRun: false });
  });

  it("produces a config the API accepts for every type that needs no input", () => {
    for (const type of TASK_TYPES) {
      if (type === "restart_container") continue;
      expect(checkTaskConfig(type, defaultTaskConfig(type)).ok).toBe(true);
    }
  });
});

describe("draftFromConfig", () => {
  it("keeps number, boolean, string, list and record values", () => {
    const config: TaskConfig = {
      retentionCount: 7,
      compress: true,
      command: "ls",
      args: ["-l", "/"],
      env: { A: "b" },
    };
    expect(draftFromConfig(config)).toEqual({
      retentionCount: 7,
      compress: true,
      command: "ls",
      args: ["-l", "/"],
      env: { A: "b" },
    });
  });

  it("keeps empty lists and records", () => {
    const draft = draftFromConfig({ args: [], env: {} });
    expect(draft.args).toEqual([]);
    expect(draft.env).toEqual({});
  });

  it("drops keys holding undefined", () => {
    const draft = draftFromConfig({ retentionCount: 3, minAgeDays: undefined });
    expect(Object.keys(draft)).toEqual(["retentionCount"]);
  });
});

describe("withConfigValue", () => {
  it("sets a key on a new object", () => {
    const draft: ConfigDraft = { retentionCount: 7 };
    const next = withConfigValue(draft, "compress", true);
    expect(next).toEqual({ retentionCount: 7, compress: true });
    expect(next).not.toBe(draft);
  });

  it("replaces an existing key", () => {
    expect(withConfigValue({ retentionCount: 7 }, "retentionCount", 9)).toEqual(
      {
        retentionCount: 9,
      },
    );
  });

  it("removes the key when the value is undefined", () => {
    const next = withConfigValue(
      { retentionCount: 7, compress: true },
      "compress",
      undefined,
    );
    expect(Object.keys(next)).toEqual(["retentionCount"]);
  });

  it("never mutates the input", () => {
    const draft: ConfigDraft = { retentionCount: 7, compress: true };
    const snapshot = structuredClone(draft);
    withConfigValue(draft, "retentionCount", 1);
    withConfigValue(draft, "compress", undefined);
    withConfigValue(draft, "command", "ls");
    expect(draft).toEqual(snapshot);
    expect(Object.keys(draft)).toEqual(["retentionCount", "compress"]);
  });
});

function firstIssueMessage(
  type: TaskType,
  draft: ConfigDraft,
  key: string,
): string | undefined {
  const parsed = TASK_CONFIG_SCHEMAS[type].safeParse(draft);
  if (parsed.success) return undefined;
  return parsed.error.issues.find((issue) => issue.path[0] === key)?.message;
}

describe("checkTaskConfig", () => {
  it("fills defaults on a valid draft", () => {
    expect(checkTaskConfig("forge_gc", { imageRetention: 5 })).toEqual({
      ok: true,
      config: {
        imageRetention: 5,
        logRetentionDays: 30,
        buildCacheMaxMb: 2_048,
        buildCacheMaxAgeDays: 14,
        builderPruneHours: 72,
        diskLowPercent: 15,
        dryRun: false,
      },
    });
  });

  it("strips keys the type's schema does not know", () => {
    const result = checkTaskConfig("backup_postgres", {
      retentionCount: 3,
      command: "rm",
      imageRetention: 4,
    });
    expect(result).toEqual({ ok: true, config: { retentionCount: 3 } });
  });

  it("reports a missing required field as Required", () => {
    const result = checkTaskConfig("restart_container", {});
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.containerNames).toBe("Required");
  });

  it("reports run_command without a command as Required", () => {
    const result = checkTaskConfig("run_command", { args: [] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.command).toBe("Required");
  });

  it("reports an out-of-range value under its key, not as Required", () => {
    const result = checkTaskConfig("forge_gc", { imageRetention: 99 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(typeof result.issues.imageRetention).toBe("string");
      expect(result.issues.imageRetention?.length).toBeGreaterThan(0);
      expect(result.issues.imageRetention).not.toBe("Required");
      expect(result.issues.imageRetention).toBe(
        firstIssueMessage("forge_gc", { imageRetention: 99 }, "imageRetention"),
      );
    }
  });

  it("reports a present value of the wrong type with the schema's message", () => {
    const draft: ConfigDraft = { imageRetention: "five" };
    const result = checkTaskConfig("forge_gc", draft);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.imageRetention).not.toBe("Required");
      expect(result.issues.imageRetention).toBe(
        firstIssueMessage("forge_gc", draft, "imageRetention"),
      );
    }
  });

  it("reports an empty required list under its key, not as Required", () => {
    const result = checkTaskConfig("restart_container", { containerNames: [] });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.containerNames?.length).toBeGreaterThan(0);
      expect(result.issues.containerNames).not.toBe("Required");
    }
  });

  it("files a nested issue under its top-level key", () => {
    const draft: ConfigDraft = { containerNames: ["ok", "bad name!"] };
    const result = checkTaskConfig("restart_container", draft);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(Object.keys(result.issues)).toEqual(["containerNames"]);
      expect(result.issues.containerNames).toBe(
        firstIssueMessage("restart_container", draft, "containerNames"),
      );
    }
  });

  it("carries a refinement's message", () => {
    const result = checkTaskConfig("run_command", {
      command: "ls",
      cwd: "relative/path",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.cwd).toBe("Path must be absolute");
  });

  it("keeps the first message when a key has several issues", () => {
    const draft: ConfigDraft = { command: "ls", cwd: "" };
    const result = checkTaskConfig("run_command", draft);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.cwd).toBe(
        firstIssueMessage("run_command", draft, "cwd"),
      );
    }
  });

  it("reports every failing key", () => {
    const result = checkTaskConfig("forge_gc", {
      imageRetention: 0,
      diskLowPercent: 100,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(Object.keys(result.issues).sort()).toEqual([
        "diskLowPercent",
        "imageRetention",
      ]);
    }
  });
});

describe("parseSize", () => {
  it("reads binary units", () => {
    expect(parseSize("500MB")).toBe(500 * MB);
    expect(parseSize("1.5 gb")).toBe(1.5 * GB);
    expect(parseSize("1kb")).toBe(KB);
    expect(parseSize("2TB")).toBe(2 * TB);
    expect(parseSize("2048b")).toBe(2_048);
  });

  it("reads a bare number as bytes", () => {
    expect(parseSize("2048")).toBe(2_048);
    expect(parseSize("0")).toBe(0);
  });

  it("is case-insensitive and trims", () => {
    expect(parseSize("  1 Kb  ")).toBe(KB);
    expect(parseSize("1 tB")).toBe(TB);
  });

  it("rounds to whole bytes", () => {
    expect(parseSize("1.1kb")).toBe(Math.round(1.1 * 1024));
    expect(parseSize("1.5kb")).toBe(1_536);
    expect(parseSize("0.0001kb")).toBe(0);
  });

  it("is null when unreadable", () => {
    expect(parseSize("")).toBeNull();
    expect(parseSize("   ")).toBeNull();
    expect(parseSize("5 pb")).toBeNull();
    expect(parseSize("-1mb")).toBeNull();
    expect(parseSize("mb")).toBeNull();
    expect(parseSize("abc")).toBeNull();
    expect(parseSize("1.5.5mb")).toBeNull();
    expect(parseSize("1e3")).toBeNull();
    expect(parseSize("5m")).toBeNull();
  });
});

describe("sizeInput", () => {
  it("uses the largest exact unit", () => {
    expect(sizeInput(536_870_912)).toBe("512MB");
    expect(sizeInput(KB)).toBe("1KB");
    expect(sizeInput(MB)).toBe("1MB");
    expect(sizeInput(GB)).toBe("1GB");
    expect(sizeInput(TB)).toBe("1TB");
    expect(sizeInput(512 * GB)).toBe("512GB");
    expect(sizeInput(1_536 * KB)).toBe("1536KB");
    expect(sizeInput(1_024 * TB)).toBe("1024TB");
  });

  it("falls back to the bare number", () => {
    expect(sizeInput(1_536)).toBe("1536");
    expect(sizeInput(1_023)).toBe("1023");
    expect(sizeInput(1)).toBe("1");
  });

  it("round-trips through parseSize", () => {
    for (const bytes of [
      1,
      1_023,
      1_536,
      KB,
      3 * MB,
      1_536 * KB,
      512 * GB,
      7 * TB,
    ]) {
      expect(parseSize(sizeInput(bytes))).toBe(bytes);
    }
  });
});

describe("parseDuration", () => {
  it("reads units", () => {
    expect(parseDuration("90s")).toBe(90_000);
    expect(parseDuration("1.5h")).toBe(5_400_000);
    expect(parseDuration("10m")).toBe(600_000);
    expect(parseDuration("2500ms")).toBe(2_500);
    expect(parseDuration("1.5s")).toBe(1_500);
  });

  it("reads a bare number as milliseconds", () => {
    expect(parseDuration("2500")).toBe(2_500);
  });

  it("is null when unreadable", () => {
    expect(parseDuration("5d")).toBeNull();
    expect(parseDuration("")).toBeNull();
    expect(parseDuration("abc")).toBeNull();
    expect(parseDuration("-5s")).toBeNull();
    expect(parseDuration("s")).toBeNull();
  });
});

describe("durationInput", () => {
  it("uses the largest exact unit", () => {
    expect(durationInput(600_000)).toBe("10m");
    expect(durationInput(90_000)).toBe("90s");
    expect(durationInput(3_600_000)).toBe("1h");
    expect(durationInput(7_200_000)).toBe("2h");
    expect(durationInput(5_400_000)).toBe("90m");
    expect(durationInput(1_000)).toBe("1s");
  });

  it("falls back to milliseconds", () => {
    expect(durationInput(1_500)).toBe("1500ms");
    expect(durationInput(999)).toBe("999ms");
  });

  it("round-trips through parseDuration", () => {
    for (const ms of [
      1, 999, 1_500, 1_000, 90_000, 600_000, 5_400_000, 21_600_000,
    ]) {
      expect(parseDuration(durationInput(ms))).toBe(ms);
    }
  });
});

describe("parseFieldNumber", () => {
  it("reads bytes fields as sizes", () => {
    expect(parseFieldNumber({ format: "bytes" }, "1kb")).toBe(KB);
    expect(parseFieldNumber({ format: "bytes" }, "-1mb")).toBeNull();
  });

  it("reads ms fields as durations", () => {
    expect(parseFieldNumber({ format: "ms" }, "2s")).toBe(2_000);
    expect(parseFieldNumber({ format: "ms" }, "5d")).toBeNull();
  });

  it("reads plain fields as decimal numbers", () => {
    expect(parseFieldNumber({ format: null }, "42")).toBe(42);
    expect(parseFieldNumber({ format: null }, "-3.5")).toBe(-3.5);
    expect(parseFieldNumber({ format: null }, "0")).toBe(0);
  });

  it("rejects anything else in plain fields", () => {
    expect(parseFieldNumber({ format: null }, "")).toBeNull();
    expect(parseFieldNumber({ format: null }, "1e3")).toBeNull();
    expect(parseFieldNumber({ format: null }, "1kb")).toBeNull();
    expect(parseFieldNumber({ format: null }, "4.2.1")).toBeNull();
    expect(parseFieldNumber({ format: null }, ".5")).toBeNull();
    expect(parseFieldNumber({ format: null }, "5.")).toBeNull();
    expect(parseFieldNumber({ format: null }, "0x10")).toBeNull();
  });
});

describe("fieldNumberInput", () => {
  it("writes each format as its inverse reads it", () => {
    expect(fieldNumberInput({ format: "bytes" }, MB)).toBe("1MB");
    expect(fieldNumberInput({ format: "ms" }, 90_000)).toBe("90s");
    expect(fieldNumberInput({ format: null }, 42)).toBe("42");
    expect(fieldNumberInput({ format: null }, -3.5)).toBe("-3.5");
  });

  it("round-trips through parseFieldNumber", () => {
    const cases: Array<[{ format: "bytes" | "ms" | null }, number]> = [
      [{ format: "bytes" }, 1_536],
      [{ format: "bytes" }, 512 * GB],
      [{ format: "ms" }, 1_500],
      [{ format: "ms" }, 600_000],
      [{ format: null }, 7],
      [{ format: null }, 2.25],
    ];
    for (const [field, value] of cases) {
      expect(parseFieldNumber(field, fieldNumberInput(field, value))).toBe(
        value,
      );
    }
  });
});

describe("parseEnvLine", () => {
  it("splits on the first equals sign", () => {
    expect(parseEnvLine("A=b=c")).toEqual(["A", "b=c"]);
    expect(parseEnvLine("KEY=value")).toEqual(["KEY", "value"]);
  });

  it("trims the key", () => {
    expect(parseEnvLine(" K =v")).toEqual(["K", "v"]);
  });

  it("allows an empty value", () => {
    expect(parseEnvLine("A=")).toEqual(["A", ""]);
  });

  it("is null without a key or an equals sign", () => {
    expect(parseEnvLine("=x")).toBeNull();
    expect(parseEnvLine("x")).toBeNull();
    expect(parseEnvLine(" =x")).toBeNull();
    expect(parseEnvLine("")).toBeNull();
  });
});

describe("DISRUPTIVE_TASK_TYPES", () => {
  it("holds exactly the types that reboot, restart or run arbitrary commands", () => {
    const expected: TaskType[] = [
      "forge_reboot",
      "reboot_server",
      "restart_container",
      "run_command",
    ];
    expect([...DISRUPTIVE_TASK_TYPES].sort()).toEqual([...expected].sort());
  });
});
