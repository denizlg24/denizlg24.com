import {
  DEPLOY_BUILDERS,
  DEPLOY_DOMAIN_MODES,
  DEPLOY_RUNTIMES,
} from "@repo/schemas/cloud";
import {
  type DeploymentFeedItem,
  deploymentFeedItemSchema,
  deploySiteRequestSchema,
  deploySiteResponseSchema,
  domainSchema,
  formatSettingValue,
  parseSettingValue,
  type SettingsSource,
  type SettingsSourceAccepted,
  type SettingsSourcePreview,
  type SettingValue,
  settingsSchema,
  settingsSourcePreviewSchema,
  settingsSourceResultSchema,
  settingsSourceStateSchema,
  siteCreateProperties,
  siteSchema,
} from "@repo/schemas/platform";
import type { Command, Ctx, OptionSpecs } from "../command";
import { ApiError, CliError, UsageError } from "../errors";
import { idFor } from "../ids";
import { parseTags } from "../input";
import { cell, listEnvelope } from "../output";
import { confirmDestructive } from "../prompt";
import {
  currentEtag,
  renderWrite,
  WAIT_OPTIONS,
  waitOptions,
  writeResource,
} from "../writes";
import { listResources } from "./resource";

const SITE_TYPE = "Deniz.Web/sites";
const DOMAIN_TYPE = "Deniz.Web/sites/domains";
const SETTINGS_TYPE = "Deniz.Web/sites/settings";
const DEFAULT_SLOT = "default";
const DEPLOY_TIMEOUT_SECONDS = 1800;
const DEPLOY_POLL_SECONDS = 3;

const SITE_FLAGS: OptionSpecs = {
  slug: { type: "string", description: "project slug (default: site name)" },
  repo: { type: "string", description: "GitHub owner/name" },
  branch: { type: "string", description: "production branch" },
  "root-dir": { type: "string", description: "root directory in the repo" },
  framework: { type: "string", description: "framework preset" },
  builder: { type: "string", description: DEPLOY_BUILDERS.join("|") },
  runtime: { type: "string", description: DEPLOY_RUNTIMES.join("|") },
  "runtime-version": { type: "string", description: "pinned runtime version" },
  "health-path": { type: "string", description: "health check path" },
  "health-timeout-ms": {
    type: "string",
    description: "milliseconds a new container has to answer (5000-600000)",
  },
  "memory-mb": { type: "string", description: "memory reservation (MB)" },
  "memory-limit-mb": { type: "string", description: "memory limit (MB)" },
  cpu: { type: "string", description: "CPU limit" },
  "auto-deploy": { type: "boolean", description: "deploy on push" },
  "no-auto-deploy": { type: "boolean", description: "do not deploy on push" },
  "preview-deploys": { type: "boolean", description: "build previews" },
  "no-preview-deploys": {
    type: "boolean",
    description: "do not build previews",
  },
  tag: { type: "string", multiple: true, description: "tag key=value" },
};

function toggle(ctx: Ctx, on: string, off: string): boolean | undefined {
  if (ctx.bool(on) && ctx.bool(off)) {
    throw new UsageError(`--${on} and --${off} are exclusive`);
  }
  if (ctx.bool(on)) return true;
  if (ctx.bool(off)) return false;
  return undefined;
}

function oneOf<T extends string>(
  flag: string,
  value: string | undefined,
  allowed: readonly T[],
): T | undefined {
  if (value === undefined) return undefined;
  const match = allowed.find((candidate) => candidate === value);
  if (match === undefined) {
    throw new UsageError(`--${flag} is one of ${allowed.join("|")}`);
  }
  return match;
}

function parseRepo(repo: string): { owner: string; name: string } {
  const [owner, name, ...rest] = repo.split("/");
  if (!owner || !name || rest.length > 0) {
    throw new UsageError("--repo expects owner/name");
  }
  return { owner, name };
}

interface Repository {
  owner: string;
  name: string;
  productionBranch: string;
}

function siteProperties(
  ctx: Ctx,
  repository: Repository | undefined,
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const assign = (key: string, value: unknown) => {
    if (value !== undefined) properties[key] = value;
  };
  assign("projectSlug", ctx.str("slug"));
  assign("repository", repository);
  assign("rootDirectory", ctx.str("root-dir"));
  assign("framework", ctx.str("framework"));
  assign("builder", oneOf("builder", ctx.str("builder"), DEPLOY_BUILDERS));
  assign("runtime", oneOf("runtime", ctx.str("runtime"), DEPLOY_RUNTIMES));
  assign("runtimeVersion", ctx.str("runtime-version"));
  assign("healthPath", ctx.str("health-path"));
  assign("healthTimeoutMs", ctx.int("health-timeout-ms"));
  assign("memoryReservationMb", ctx.int("memory-mb"));
  assign("memoryLimitMb", ctx.int("memory-limit-mb"));
  assign("cpuLimit", ctx.int("cpu"));
  assign("autoDeploy", toggle(ctx, "auto-deploy", "no-auto-deploy"));
  assign(
    "previewDeploys",
    toggle(ctx, "preview-deploys", "no-preview-deploys"),
  );
  return properties;
}

function sitePath(
  ctx: Ctx,
  index = 0,
): { group: string; name: string; id: string } {
  const name = ctx.positional(index, "site");
  const group = ctx.groupName();
  return { group, name, id: idFor(group, SITE_TYPE, name) };
}

async function readSettings(
  ctx: Ctx,
  id: string,
): Promise<{
  values: Record<string, SettingValue>;
  etag: string | null;
  resource: ReturnType<typeof settingsSchema.parse> | null;
}> {
  try {
    const { data } = await ctx.api.json(settingsSchema, "GET", id);
    return {
      values: { ...data.properties.values },
      etag: data.etag,
      resource: data,
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return { values: {}, etag: null, resource: null };
    }
    throw error;
  }
}

async function writeSettings(
  ctx: Ctx,
  id: string,
  values: Record<string, SettingValue>,
  etag: string | null,
): Promise<void> {
  const outcome = await writeResource(
    ctx.api,
    "PUT",
    id,
    { body: { properties: { values } }, ifMatch: etag ?? undefined },
    waitOptions(ctx),
  );
  ctx.print(renderWrite(outcome, id));
}

/** Worth another poll: the run goes on whatever happened to this request. */
function isTransient(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.status === 429 || error.status >= 500;
  }
  return error instanceof CliError && error.code === "NETWORK_ERROR";
}

/** Polls until the deployment is terminal, reporting each change on stderr. */
async function followDeployment(
  ctx: Ctx,
  deploymentId: string,
  timeoutSeconds: number,
): Promise<DeploymentFeedItem> {
  const deadline = Date.now() + timeoutSeconds * 1000;
  let seen = "";
  for (;;) {
    let seconds = DEPLOY_POLL_SECONDS;
    try {
      const { data, response } = await ctx.api.json(
        deploymentFeedItemSchema,
        "GET",
        `/deployments/${deploymentId}`,
        { signal: AbortSignal.timeout(Math.max(deadline - Date.now(), 1)) },
      );
      const phase = data.phase ? ` (${data.phase})` : "";
      const state = `${data.status}${phase}`;
      if (state !== seen) console.error(`${deploymentId}: ${state}`);
      seen = state;
      if (data.terminal) return data;
      const header = response.headers.get("retry-after");
      const hinted = header ? Number(header) : Number.NaN;
      if (hinted >= 0) seconds = Math.min(hinted, 10);
    } catch (error) {
      if (!isTransient(error)) throw error;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new CliError(
        "DEPLOY_TIMEOUT",
        `Deployment ${deploymentId} not finished after ${timeoutSeconds}s (${seen || "no status"})`,
      );
    }
    await Bun.sleep(Math.min(seconds * 1000, remaining));
  }
}

const SLOT_OPTION: OptionSpecs = {
  slot: {
    type: "string",
    description: `settings document (default ${DEFAULT_SLOT})`,
  },
};

function parseSource(raw: string | undefined): SettingsSource {
  if (raw === "legacy" || raw === "platform") return raw;
  throw new UsageError("The source is legacy or platform");
}

function parseAccepted(raw: string): SettingsSourceAccepted {
  const index = raw.indexOf(":");
  const environment = raw.slice(0, index);
  const key = raw.slice(index + 1);
  if (index < 1 || key === "") {
    throw new UsageError(`--accept expects environment:KEY, got "${raw}"`);
  }
  return { environment, key };
}

function comparisonTable(preview: SettingsSourcePreview) {
  return {
    columns: ["ENVIRONMENT", "STATE", "KEY"],
    rows: preview.environments.flatMap((entry) => {
      const named = (state: string, keys: string[]) =>
        keys.map((key) => [entry.environment, state, key]);
      if (entry.status !== "compared") {
        const state = entry.inUse === false ? "not-in-use" : entry.status;
        return entry.unresolved.length > 0
          ? named(state, entry.unresolved)
          : [[entry.environment, state, "-"]];
      }
      return [
        ...named("missing", entry.missing),
        ...named("extra", entry.extra),
        ...named("different", entry.different),
        ...named("same", entry.same),
      ];
    }),
  };
}

export const siteCommands: Command[] = [
  {
    path: ["site", "settings-source", "show"],
    summary: "Show what a site's environment is resolved from",
    usage: "<site> -g group",
    async run(ctx) {
      const { data } = await ctx.api.json(
        settingsSourceStateSchema,
        "GET",
        `${sitePath(ctx).id}/settingsSource`,
      );
      ctx.print({
        data,
        table: { columns: ["SOURCE"], rows: [[data.source]] },
      });
      return undefined;
    },
  },
  {
    path: ["site", "settings-source", "preview"],
    summary: "Compare the two sources by key name, without switching",
    usage: "<site> [platform|legacy] -g group",
    async run(ctx) {
      const source = parseSource(ctx.args[1] ?? "platform");
      const { data } = await ctx.api.json(
        settingsSourcePreviewSchema,
        "POST",
        `${sitePath(ctx).id}/settingsSource/preview`,
        { body: { source } },
      );
      ctx.print({ data, table: comparisonTable(data) });
      return undefined;
    },
  },
  {
    path: ["site", "settings-source", "set"],
    summary: "Switch what a site's next deployment resolves from",
    usage: "<site> platform|legacy [--accept environment:KEY ...] -g group",
    options: {
      accept: {
        type: "string",
        multiple: true,
        description: "a difference to accept, as environment:KEY",
      },
    },
    async run(ctx) {
      const source = parseSource(ctx.positional(1, "source"));
      const accept = ctx.list("accept").map(parseAccepted);
      const { data } = await ctx.api.json(
        settingsSourceResultSchema,
        "PUT",
        `${sitePath(ctx).id}/settingsSource`,
        { body: { source, accept } },
      );
      ctx.print({
        data,
        table: {
          columns: ["SOURCE", "CHANGED"],
          rows: [[data.source, String(data.changed)]],
        },
      });
      return undefined;
    },
  },
  {
    path: ["site", "list"],
    summary: "List sites",
    usage: "[-g group]",
    async run(ctx) {
      const sites = (
        await listResources(
          ctx,
          ctx.str("group") ?? ctx.settings.group ?? undefined,
          {
            type: SITE_TYPE,
          },
        )
      ).flatMap((resource) => {
        const parsed = siteSchema.safeParse(resource);
        return parsed.success ? [parsed.data] : [];
      });
      ctx.print({
        data: listEnvelope(sites),
        table: {
          columns: [
            "GROUP",
            "NAME",
            "REPO",
            "BRANCH",
            "BUILDER",
            "PAUSED",
            "STATE",
          ],
          rows: sites.map((site) => [
            site.group,
            site.name,
            `${site.properties.repository.owner}/${site.properties.repository.name}`,
            site.properties.repository.productionBranch,
            site.properties.builder,
            site.properties.pausedAt ? "yes" : "no",
            site.provisioningState,
          ]),
        },
      });
      return undefined;
    },
  },
  {
    path: ["site", "show"],
    summary: "Show a site",
    usage: "<name> -g group",
    async run(ctx) {
      const { data } = await ctx.api.json(siteSchema, "GET", sitePath(ctx).id);
      ctx.print({ data });
      return undefined;
    },
  },
  {
    path: ["site", "create"],
    summary: "Create a site (fails if it exists)",
    usage: "<name> -g group --repo owner/name",
    options: { ...SITE_FLAGS, ...WAIT_OPTIONS },
    async run(ctx) {
      const { name, id } = sitePath(ctx);
      const repo = ctx.str("repo");
      if (!repo) throw new UsageError("--repo owner/name is required");
      const properties = siteProperties(ctx, {
        ...parseRepo(repo),
        productionBranch: ctx.str("branch") ?? "main",
      });
      properties.projectSlug ??= name;
      const valid = siteCreateProperties.safeParse(properties);
      if (!valid.success) throw new UsageError(valid.error.message);
      const tags = parseTags(ctx.list("tag"));
      const outcome = await writeResource(
        ctx.api,
        "PUT",
        id,
        { body: { properties, ...(tags ? { tags } : {}) }, ifNoneMatch: "*" },
        waitOptions(ctx),
      );
      ctx.print(renderWrite(outcome, id));
      return undefined;
    },
  },
  {
    path: ["site", "update"],
    summary: "Change a site's properties",
    usage: "<name> -g group [flags]",
    options: { ...SITE_FLAGS, ...WAIT_OPTIONS },
    async run(ctx) {
      const { id } = sitePath(ctx);
      const { data: current } = await ctx.api.json(siteSchema, "GET", id);
      const repo = ctx.str("repo");
      const branch = ctx.str("branch");
      const repository: Repository | undefined =
        repo !== undefined || branch !== undefined
          ? {
              ...current.properties.repository,
              ...(repo ? parseRepo(repo) : {}),
              ...(branch ? { productionBranch: branch } : {}),
            }
          : undefined;
      const properties = siteProperties(ctx, repository);
      const tags = parseTags(ctx.list("tag"));
      if (Object.keys(properties).length === 0 && !tags) {
        throw new UsageError("Nothing to update");
      }
      const outcome = await writeResource(
        ctx.api,
        "PATCH",
        id,
        {
          body: {
            ...(Object.keys(properties).length > 0 ? { properties } : {}),
            ...(tags ? { tags } : {}),
          },
          ifMatch: current.etag,
        },
        waitOptions(ctx),
      );
      ctx.print(renderWrite(outcome, id));
      return undefined;
    },
  },
  {
    path: ["site", "deploy"],
    summary: "Deploy a site's production branch",
    usage: "<name> -g group [--sha <commit> [--force|--reuse-live]] [--wait]",
    options: {
      sha: {
        type: "string",
        description: "full commit id on the production branch",
      },
      force: {
        type: "boolean",
        description: "queue even if already in flight",
      },
      "reuse-live": {
        type: "boolean",
        description: "accept the commit already serving",
      },
      wait: {
        type: "boolean",
        description: "follow the run and fail unless ready",
      },
      timeout: {
        type: "string",
        description: `seconds --wait allows (default ${DEPLOY_TIMEOUT_SECONDS})`,
      },
    },
    async run(ctx) {
      ctx.exactly(1);
      const { id } = sitePath(ctx);
      const sha = ctx.str("sha");
      const force = ctx.bool("force");
      const reuseLive = ctx.bool("reuse-live");
      if (sha === undefined && (force || reuseLive)) {
        throw new UsageError("--force and --reuse-live need --sha");
      }
      const request = deploySiteRequestSchema.safeParse({
        sha,
        force: force || undefined,
        reuseLive: reuseLive || undefined,
      });
      if (!request.success) {
        throw new UsageError(
          request.error.issues.map((issue) => issue.message).join("; "),
        );
      }
      const timeout = ctx.int("timeout") ?? DEPLOY_TIMEOUT_SECONDS;
      const { data: queued } = await ctx.api.json(
        deploySiteResponseSchema,
        "POST",
        `${id}/deploy`,
        { body: request.data },
      );
      if (!ctx.bool("wait")) {
        ctx.print({
          data: queued,
          table: {
            columns: ["DEPLOYMENT", "REUSED"],
            rows: [[queued.deploymentId, queued.reused ? "yes" : "no"]],
          },
        });
        return undefined;
      }
      const run = await followDeployment(ctx, queued.deploymentId, timeout);
      if (run.status !== "ready") {
        throw new CliError(
          run.failure?.code ?? `DEPLOYMENT_${run.status.toUpperCase()}`,
          run.failure?.message ?? `Deployment ${run.id} ${run.status}`,
        );
      }
      ctx.print({
        data: run,
        table: {
          columns: ["DEPLOYMENT", "STATUS", "SHA", "HOSTNAME"],
          rows: [[run.id, run.status, run.gitSha.slice(0, 7), run.hostname]],
        },
      });
      return undefined;
    },
  },
  {
    path: ["site", "delete"],
    summary: "Delete a site",
    usage: "<name> -g group --confirm <name>",
    options: {
      confirm: {
        type: "string",
        description: "the site name, or type it when prompted",
      },
      ...WAIT_OPTIONS,
    },
    async run(ctx) {
      const { name, id } = sitePath(ctx);
      const confirm = await confirmDestructive(
        name,
        ctx.str("confirm"),
        `Delete site ${name}`,
      );
      const outcome = await writeResource(
        ctx.api,
        "DELETE",
        id,
        { query: { confirm } },
        waitOptions(ctx),
      );
      ctx.print(renderWrite(outcome, id));
      return undefined;
    },
  },
  {
    path: ["site", "domains", "list"],
    summary: "List a site's domains",
    usage: "<site> -g group",
    async run(ctx) {
      const { group, id } = sitePath(ctx);
      const domains = (
        await listResources(ctx, group, { type: DOMAIN_TYPE })
      ).flatMap((resource) => {
        const parsed = domainSchema.safeParse(resource);
        return parsed.success && parsed.data.id.startsWith(`${id}/domains/`)
          ? [parsed.data]
          : [];
      });
      ctx.print({
        data: listEnvelope(domains),
        table: {
          columns: [
            "HOSTNAME",
            "MODE",
            "ORIGIN",
            "PRIMARY",
            "REDIRECT",
            "STATUS",
          ],
          rows: domains.map((domain) => [
            domain.name,
            domain.properties.mode,
            domain.properties.origin,
            domain.properties.isPrimary ? "yes" : "no",
            cell(domain.properties.redirectTo),
            domain.properties.status,
          ]),
        },
      });
      return undefined;
    },
  },
  {
    path: ["site", "domains", "add"],
    summary: "Add a domain to a site",
    usage: "<site> <hostname> -g group",
    options: {
      mode: { type: "string", description: DEPLOY_DOMAIN_MODES.join("|") },
      primary: { type: "boolean", description: "make it the primary domain" },
      ...WAIT_OPTIONS,
    },
    async run(ctx) {
      const { group, name } = sitePath(ctx);
      const hostname = ctx.positional(1, "hostname");
      const id = idFor(group, DOMAIN_TYPE, name, hostname);
      const mode = oneOf("mode", ctx.str("mode"), DEPLOY_DOMAIN_MODES);
      const outcome = await writeResource(
        ctx.api,
        "PUT",
        id,
        {
          body: {
            properties: {
              ...(mode ? { mode } : {}),
              ...(ctx.bool("primary") ? { isPrimary: true } : {}),
            },
          },
          ifNoneMatch: "*",
        },
        waitOptions(ctx),
      );
      ctx.print(renderWrite(outcome, id));
      return undefined;
    },
  },
  {
    path: ["site", "domains", "update"],
    summary: "Make a domain primary, or redirect it",
    usage: "<site> <hostname> -g group [--primary | --redirect-to host]",
    options: {
      primary: { type: "boolean", description: "make it the primary domain" },
      "redirect-to": {
        type: "string",
        description: "redirect target hostname",
      },
      "no-redirect": { type: "boolean", description: "clear the redirect" },
      ...WAIT_OPTIONS,
    },
    async run(ctx) {
      const { group, name } = sitePath(ctx);
      const id = idFor(group, DOMAIN_TYPE, name, ctx.positional(1, "hostname"));
      const properties: Record<string, unknown> = {};
      if (ctx.bool("primary")) properties.isPrimary = true;
      if (ctx.str("redirect-to") !== undefined) {
        properties.redirectTo = ctx.str("redirect-to");
      }
      if (ctx.bool("no-redirect")) properties.redirectTo = null;
      if (Object.keys(properties).length === 0) {
        throw new UsageError("Nothing to update");
      }
      const outcome = await writeResource(
        ctx.api,
        "PATCH",
        id,
        { body: { properties }, ifMatch: await currentEtag(ctx.api, id) },
        waitOptions(ctx),
      );
      ctx.print(renderWrite(outcome, id));
      return undefined;
    },
  },
  {
    path: ["site", "domains", "remove"],
    summary: "Remove a domain from a site",
    usage: "<site> <hostname> -g group --confirm <hostname>",
    options: {
      confirm: {
        type: "string",
        description: "the hostname, or type it when prompted",
      },
      ...WAIT_OPTIONS,
    },
    async run(ctx) {
      const { group, name } = sitePath(ctx);
      const hostname = ctx.positional(1, "hostname");
      const id = idFor(group, DOMAIN_TYPE, name, hostname);
      const confirm = await confirmDestructive(
        hostname,
        ctx.str("confirm"),
        `Remove domain ${hostname}`,
      );
      const outcome = await writeResource(
        ctx.api,
        "DELETE",
        id,
        { query: { confirm } },
        waitOptions(ctx),
      );
      ctx.print(renderWrite(outcome, id));
      return undefined;
    },
  },
  {
    path: ["site", "settings", "get"],
    summary: "Show a site's settings",
    usage: "<site> -g group",
    options: SLOT_OPTION,
    async run(ctx) {
      const { group, name } = sitePath(ctx);
      const id = idFor(
        group,
        SETTINGS_TYPE,
        name,
        ctx.str("slot") ?? DEFAULT_SLOT,
      );
      const { values, resource } = await readSettings(ctx, id);
      ctx.print({
        data: resource ?? { id, properties: { values } },
        table: {
          columns: ["KEY", "KIND", "VALUE"],
          rows: Object.entries(values).map(([key, value]) => [
            key,
            value.kind,
            formatSettingValue(value),
          ]),
        },
      });
      return undefined;
    },
  },
  {
    path: ["site", "settings", "set"],
    summary: "Set settings: KEY=value, KEY=@vault(v/s), KEY=@resource(r).prop",
    usage: "<site> KEY=VALUE... -g group",
    options: { ...SLOT_OPTION, ...WAIT_OPTIONS },
    async run(ctx) {
      const { group, name } = sitePath(ctx);
      const pairs = ctx.args.slice(1);
      if (pairs.length === 0) throw new UsageError("Missing KEY=VALUE");
      const id = idFor(
        group,
        SETTINGS_TYPE,
        name,
        ctx.str("slot") ?? DEFAULT_SLOT,
      );
      const { values, etag } = await readSettings(ctx, id);
      for (const pair of pairs) {
        const index = pair.indexOf("=");
        if (index < 1)
          throw new UsageError(`Expected KEY=VALUE, got "${pair}"`);
        values[pair.slice(0, index)] = parseSettingValue(pair.slice(index + 1));
      }
      await writeSettings(ctx, id, values, etag);
      return undefined;
    },
  },
  {
    path: ["site", "settings", "unset"],
    summary: "Remove settings by key",
    usage: "<site> KEY... -g group",
    options: { ...SLOT_OPTION, ...WAIT_OPTIONS },
    async run(ctx) {
      const { group, name } = sitePath(ctx);
      const keys = ctx.args.slice(1);
      if (keys.length === 0) throw new UsageError("Missing KEY");
      const id = idFor(
        group,
        SETTINGS_TYPE,
        name,
        ctx.str("slot") ?? DEFAULT_SLOT,
      );
      const { values, etag } = await readSettings(ctx, id);
      const missing = keys.filter((key) => !(key in values));
      if (missing.length > 0) {
        throw new UsageError(`Not set: ${missing.join(", ")}`);
      }
      for (const key of keys) delete values[key];
      await writeSettings(ctx, id, values, etag);
      return undefined;
    },
  },
];
