import {
  formatSettingValue,
  type JobProperties,
  jobSchema,
  nextCronRuns,
  runJobResponseSchema,
  type SchedulerRun,
  schedulerRunListSchema,
  secretSchema,
  vaultSchema,
  whatIfResultSchema,
} from "@repo/schemas/platform";
import { z } from "zod";
import type { Command, Ctx, OptionSpecs } from "../command";
import { ApiError, CliError, UsageError } from "../errors";
import { idFor } from "../ids";
import {
  avoidSecretCollisions,
  type ImportPlan,
  legacyJobSchema,
  parseGroupRule,
  planPicronImport,
} from "../job-import";
import { listEnvelope } from "../output";
import { confirmDestructive } from "../prompt";
import {
  currentEtag,
  renderWrite,
  WAIT_OPTIONS,
  waitOptions,
  writeResource,
} from "../writes";
import { listResources } from "./resource";
import { whatIfText } from "./what-if";

const JOB_TYPE = "Deniz.Scheduler/jobs";
const VAULT_TYPE = "Deniz.KeyVault/vaults";

function jobPath(group: string, name: string): string {
  return `/resourceGroups/${group}/providers/${JOB_TYPE}/${name}`;
}

function jobTarget(ctx: Ctx): { group: string; name: string; path: string } {
  const name = ctx.positional(0, "job");
  const group = ctx.groupName();
  return { group, name, path: jobPath(group, name) };
}

function targetSummary(properties: JobProperties): string {
  const { target } = properties;
  if (target.kind === "url") return `${target.method} ${target.url}`;
  if (target.kind === "site") {
    return `${target.method} ${target.site}${target.path} [${target.slot}]`;
  }
  return `exec ${target.site} [${target.slot}] ${target.command.join(" ")}`;
}

function lastRunSummary(properties: JobProperties): string {
  const { lastRun } = properties;
  if (!lastRun) return "-";
  const took = lastRun.durationMs === null ? "" : ` ${lastRun.durationMs}ms`;
  return `${lastRun.status}${took} @ ${lastRun.at}`;
}

function runRow(run: SchedulerRun): string[] {
  return [
    run.startedAt,
    run.status,
    run.trigger,
    String(run.attempt),
    run.durationMs === null ? "-" : `${run.durationMs}ms`,
    run.httpStatus === null ? "-" : String(run.httpStatus),
    run.error ?? "",
  ];
}

const LEGACY_OPTIONS: OptionSpecs = {
  "from-picron": {
    type: "string",
    description: "base URL of the legacy picron to import from",
  },
  "picron-user": {
    type: "string",
    description: "legacy picron user (default PICRON_ADMIN_USER)",
  },
  "picron-password": {
    type: "string",
    description: "legacy picron password (default PICRON_ADMIN_PASSWORD)",
  },
  "group-for": {
    type: "string",
    multiple: true,
    description: "<url-prefix>=<group>; the longest matching prefix wins",
  },
  "time-zone": {
    type: "string",
    description: "zone of the imported schedules (default UTC, picron's own)",
  },
  vault: {
    type: "string",
    description: "vault for moved secrets (default <group>-kv)",
  },
  "dry-run": {
    type: "boolean",
    description: "print the what-if, write nothing",
  },
};

async function fetchLegacyJobs(ctx: Ctx, base: string) {
  const user = ctx.str("picron-user") ?? process.env.PICRON_ADMIN_USER;
  const password =
    ctx.str("picron-password") ?? process.env.PICRON_ADMIN_PASSWORD;
  if (!user || !password) {
    throw new UsageError(
      "Pass --picron-user/--picron-password or set PICRON_ADMIN_USER/PICRON_ADMIN_PASSWORD",
    );
  }
  const root = base.replace(/\/+$/, "");
  const login = await fetch(`${root}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: user, password }),
  });
  if (!login.ok) {
    throw new CliError(
      "PICRON_LOGIN_FAILED",
      `Picron login: HTTP ${login.status}`,
    );
  }
  const { token } = z.object({ token: z.string() }).parse(await login.json());
  const list = await fetch(`${root}/api/jobs`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!list.ok) {
    throw new CliError(
      "PICRON_LIST_FAILED",
      `Picron jobs: HTTP ${list.status}`,
    );
  }
  return z.array(legacyJobSchema).parse(await list.json());
}

function planText(plan: ImportPlan): string {
  const lines = [
    `${plan.jobs.length} job(s), ${plan.secrets.length} secret(s) to move, ${plan.skipped.length} skipped`,
  ];
  for (const secret of plan.secrets) {
    lines.push(
      `  secret ${secret.vault}/${secret.name} (header ${secret.header}; ${secret.usedBy.join(", ")})`,
    );
  }
  for (const skip of plan.skipped) {
    lines.push(`  skipped ${skip.source} (${skip.url}): ${skip.reason}`);
  }
  return lines.join("\n");
}

async function secretExists(
  ctx: Ctx,
  group: string,
  vault: string,
  name: string,
): Promise<boolean> {
  try {
    await ctx.api.json(
      secretSchema,
      "GET",
      `/resourceGroups/${group}/providers/${VAULT_TYPE}/${vault}/secrets/${name}`,
    );
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return false;
    throw error;
  }
}

function warnPlaintext(plan: ImportPlan): void {
  for (const warning of plan.warnings) {
    process.stderr.write(
      `warning: ${warning.job} keeps credential-looking material in plaintext (${warning.where.join("; ")}); move it to the vault by hand\n`,
    );
  }
}

async function ensureVault(ctx: Ctx, group: string, vault: string) {
  const path = `/resourceGroups/${group}/providers/${VAULT_TYPE}/${vault}`;
  try {
    await ctx.api.json(vaultSchema, "GET", path);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) throw error;
    await ctx.api.json(vaultSchema, "PUT", path, { body: {} });
  }
}

async function importFromPicron(
  ctx: Ctx,
  base: string,
): Promise<number | undefined> {
  const rules = ctx.list("group-for").map((raw) => {
    try {
      return parseGroupRule(raw);
    } catch (error) {
      throw new UsageError(
        error instanceof Error ? error.message : String(error),
      );
    }
  });
  if (rules.length === 0) throw new UsageError("Pass at least one --group-for");
  const vaultOverride = ctx.str("vault");
  const plan = await avoidSecretCollisions(
    planPicronImport(await fetchLegacyJobs(ctx, base), {
      rules,
      timeZone: ctx.str("time-zone") ?? "UTC",
      ...(vaultOverride ? { vaultFor: () => vaultOverride } : {}),
    }),
    (group, vault, name) => secretExists(ctx, group, vault, name),
  );
  warnPlaintext(plan);

  if (ctx.bool("dry-run")) {
    const groups = [...new Set(plan.jobs.map((job) => job.group))];
    const texts: string[] = [planText(plan)];
    const reports: unknown[] = [];
    for (const group of groups) {
      const { data } = await ctx.api.json(
        whatIfResultSchema,
        "POST",
        `/resourceGroups/${group}/whatIf`,
        {
          body: {
            resources: plan.jobs
              .filter((job) => job.group === group)
              .map((job) => ({
                id: jobPath(group, job.name),
                operation: "put",
                properties: job.properties,
              })),
          },
        },
      );
      reports.push(data);
      texts.push(whatIfText(data));
    }
    ctx.print({
      data: {
        jobs: plan.jobs.map(({ group, name, source }) => ({
          group,
          name,
          source,
        })),
        secrets: plan.secrets.map(({ vault, name, header, usedBy }) => ({
          vault,
          name,
          header,
          usedBy,
        })),
        skipped: plan.skipped,
        warnings: plan.warnings,
        whatIf: reports,
      },
      text: texts.join("\n"),
    });
    return undefined;
  }

  for (const secret of plan.secrets) {
    await ensureVault(ctx, secret.group, secret.vault);
    const path = `/resourceGroups/${secret.group}/providers/${VAULT_TYPE}/${secret.vault}/secrets/${secret.name}`;
    await ctx.api.json(secretSchema, "PUT", path, {
      body: { value: secret.value, tags: { source: "picron-import" } },
    });
  }
  const rows: string[][] = [];
  for (const job of plan.jobs) {
    const id = idFor(job.group, JOB_TYPE, job.name);
    try {
      const outcome = await writeResource(
        ctx.api,
        "PUT",
        jobPath(job.group, job.name),
        {
          body: { properties: job.properties },
          ifNoneMatch: "*",
        },
        waitOptions(ctx),
      );
      rows.push([
        outcome.kind === "deleted" ? "deleted" : "created",
        id,
        job.source,
      ]);
    } catch (error) {
      if (error instanceof ApiError && error.code === "RESOURCE_EXISTS") {
        rows.push(["exists", id, job.source]);
      } else {
        throw error;
      }
    }
  }
  for (const skip of plan.skipped)
    rows.push(["skipped", skip.url, `${skip.source}: ${skip.reason}`]);
  ctx.print({
    data: {
      jobs: rows.map(([result, id, source]) => ({ result, id, source })),
      secrets: plan.secrets.map(({ vault, name }) => `${vault}/${name}`),
      warnings: plan.warnings,
    },
    table: { columns: ["RESULT", "ID", "SOURCE"], rows },
  });
  return undefined;
}

async function setEnabled(ctx: Ctx, enabled: boolean): Promise<undefined> {
  const { group, name, path } = jobTarget(ctx);
  const outcome = await writeResource(
    ctx.api,
    "PATCH",
    path,
    {
      body: { properties: { enabled } },
      ifMatch: await currentEtag(ctx.api, path),
    },
    waitOptions(ctx),
  );
  ctx.print(renderWrite(outcome, idFor(group, JOB_TYPE, name)));
  return undefined;
}

export const jobCommands: Command[] = [
  {
    path: ["job", "list"],
    summary: "List scheduler jobs (all groups unless -g)",
    usage: "[-g group]",
    async run(ctx) {
      const jobs = (
        await listResources(
          ctx,
          ctx.str("group") ?? ctx.settings.group ?? undefined,
          { type: JOB_TYPE },
        )
      ).flatMap((resource) => {
        const parsed = jobSchema.safeParse(resource);
        return parsed.success ? [parsed.data] : [];
      });
      ctx.print({
        data: listEnvelope(jobs),
        table: {
          columns: [
            "GROUP",
            "NAME",
            "SCHEDULE",
            "ENABLED",
            "TARGET",
            "LAST RUN",
          ],
          rows: jobs.map((job) => [
            job.group,
            job.name,
            `${job.properties.schedule.expression} ${job.properties.schedule.timeZone}`,
            job.properties.enabled ? "yes" : "no",
            targetSummary(job.properties),
            lastRunSummary(job.properties),
          ]),
        },
      });
      return undefined;
    },
  },
  {
    path: ["job", "show"],
    summary: "Show one job with its next fire times",
    usage: "<job> -g group",
    async run(ctx) {
      const { path } = jobTarget(ctx);
      const { data } = await ctx.api.json(jobSchema, "GET", path);
      const { properties } = data;
      const next = properties.enabled
        ? nextCronRuns(
            properties.schedule.expression,
            properties.schedule.timeZone,
            new Date(),
            5,
          ).map((date) => date.toISOString())
        : [];
      const headers =
        properties.target.kind === "exec"
          ? []
          : Object.entries(properties.target.headers).map(
              ([key, value]) => `  ${key}: ${formatSettingValue(value)}`,
            );
      ctx.print({
        data: { ...data, nextFires: next },
        text: [
          `${data.id} (${data.provisioningState}, ${data.etag})`,
          `schedule  ${properties.schedule.expression} ${properties.schedule.timeZone}`,
          `target    ${targetSummary(properties)}`,
          ...(headers.length > 0 ? ["headers", ...headers] : []),
          `enabled   ${properties.enabled}`,
          `last run  ${lastRunSummary(properties)}`,
          `next      ${next.join(", ") || "-"}`,
        ].join("\n"),
      });
      return undefined;
    },
  },
  {
    path: ["job", "run"],
    summary: "Run a job now, outside its schedule",
    usage: "<job> -g group",
    async run(ctx) {
      const { path } = jobTarget(ctx);
      const { data } = await ctx.api.json(
        runJobResponseSchema,
        "POST",
        `${path}/run`,
      );
      ctx.print({
        data,
        table: {
          columns: ["RESULT", "AT"],
          rows: [
            [data.started ? "started" : "already running", data.triggeredAt],
          ],
        },
      });
      return undefined;
    },
  },
  {
    path: ["job", "runs"],
    summary: "Show a job's run history, newest first",
    usage: "<job> -g group [--limit n]",
    options: {
      limit: {
        type: "string",
        description: "runs to show (1-200, default 50)",
      },
    },
    async run(ctx) {
      const { path } = jobTarget(ctx);
      const { data } = await ctx.api.json(
        schedulerRunListSchema,
        "GET",
        `${path}/runs`,
        { query: { limit: ctx.int("limit") } },
      );
      ctx.print({
        data,
        table: {
          columns: [
            "STARTED",
            "STATUS",
            "TRIGGER",
            "ATTEMPTS",
            "TOOK",
            "HTTP",
            "ERROR",
          ],
          rows: data.value.map(runRow),
        },
      });
      return undefined;
    },
  },
  {
    path: ["job", "enable"],
    summary: "Enable a job",
    usage: "<job> -g group",
    options: WAIT_OPTIONS,
    run: (ctx) => setEnabled(ctx, true),
  },
  {
    path: ["job", "disable"],
    summary: "Disable a job",
    usage: "<job> -g group",
    options: WAIT_OPTIONS,
    run: (ctx) => setEnabled(ctx, false),
  },
  {
    path: ["job", "import"],
    summary:
      "Import jobs from a legacy picron, disabled, secrets moved to the vault",
    usage: "--from-picron <url> --group-for <prefix>=<group> [--dry-run]",
    options: { ...LEGACY_OPTIONS, ...WAIT_OPTIONS },
    async run(ctx) {
      const base = ctx.str("from-picron");
      if (!base) throw new UsageError("Pass --from-picron <url>");
      return importFromPicron(ctx, base);
    },
  },
  {
    path: ["job", "delete"],
    summary: "Delete a job from the registry and picron",
    usage: "<job> -g group [--confirm name]",
    options: {
      confirm: { type: "string", description: "the job's name" },
      ...WAIT_OPTIONS,
    },
    async run(ctx) {
      const { group, name, path } = jobTarget(ctx);
      await confirmDestructive(name, ctx.str("confirm"), `Delete job ${name}`);
      const outcome = await writeResource(
        ctx.api,
        "DELETE",
        path,
        { ifMatch: await currentEtag(ctx.api, path) },
        waitOptions(ctx),
      );
      ctx.print(renderWrite(outcome, idFor(group, JOB_TYPE, name)));
      return undefined;
    },
  },
];
