import {
  type Database,
  NotFoundError,
  ValidationError,
} from "@repo/cloud-core";
import {
  findResourceRecord,
  getDeploymentFeedItem,
  getOperation,
  getResource,
} from "@repo/cloud-core/platform";
import {
  deploySiteRequestSchema,
  formatResourceId,
  isResourceType,
  type ParsedResourceId,
  PLATFORM_API_PREFIX,
  propertiesInputSchema,
  resourcePropertySchemas,
  type SettingValue,
  settingReferences,
  settingsProperties,
  siteProperties,
} from "@repo/schemas/platform";
import type { Context } from "hono";
import { z } from "zod";

import { jsonBody } from "../http";
import type { GithubWorkspace } from "./policy";
import type { GithubPrincipal } from "./principal";

export interface Refusal {
  code:
    | "GITHUB_TOKEN_FORBIDDEN"
    | "SETTING_REFERENCE_NOT_ALLOWED"
    | "REPOSITORY_CHANGE_NOT_ALLOWED"
    | "DEPLOY_REF_NOT_ALLOWED";
  message: string;
}

const FORBIDDEN: Refusal = {
  code: "GITHUB_TOKEN_FORBIDDEN",
  message: "This token may not make that request",
};

const RESOURCE_NAME = "[a-z][a-z0-9-]{1,62}";
const HOSTNAME = "[a-z0-9][a-z0-9.-]{0,252}";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const GROUP_READABLE_TYPES = [
  "Deniz.Data/postgresDatabases",
  "Deniz.Data/mongoDatabases",
  "Deniz.Data/redisCaches",
  "Deniz.Storage/buckets",
  "Deniz.Search/meiliIndexes",
  "Deniz.KeyVault/vaults",
];

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function siteId(workspace: GithubWorkspace): ParsedResourceId {
  return {
    group: workspace.group,
    type: "Deniz.Web/sites",
    names: [workspace.site],
  };
}

function settingsId(workspace: GithubWorkspace): ParsedResourceId {
  return {
    group: workspace.group,
    type: "Deniz.Web/sites/settings",
    names: [workspace.site, "default"],
  };
}

interface Request {
  context: Context;
  db: Database;
  principal: GithubPrincipal;
  workspace: GithubWorkspace;
}

type Check = (request: Request, match: string) => Promise<Refusal | null>;

interface Rule {
  methods: readonly string[];
  /** Matched against the whole path below `/platform/v1`. */
  path: RegExp;
  applyOnly?: boolean;
  check?: Check;
}

async function currentSite(db: Database, workspace: GithubWorkspace) {
  const record = await findResourceRecord(db, siteId(workspace));
  return {
    backed: record.row.backingId !== null,
    properties: siteProperties.parse(record.row.properties),
  };
}

const writeBodySchema = z.object({
  properties: propertiesInputSchema.optional(),
  settings: z.unknown().optional(),
});

async function writeBody(context: Context) {
  const parsed = writeBodySchema.safeParse(await jsonBody(context, true));
  if (!parsed.success) {
    throw new ValidationError("Not a resource body", "INVALID_BODY");
  }
  return parsed.data;
}

const repositoryPatchSchema = z.object({
  owner: z.string(),
  name: z.string(),
});

const checkSiteWrite: Check = async ({ context, db, workspace }) => {
  // Creating a site picks its project, and with it that project's bindings.
  const site = await currentSite(db, workspace);
  if (!site.backed) return FORBIDDEN;
  const body = await writeBody(context);
  if (body.settings !== undefined) return FORBIDDEN;
  const repository = body.properties?.repository;
  if (repository === undefined) return null;
  const next = repositoryPatchSchema.safeParse(repository);
  const current = site.properties.repository;
  return next.success &&
    next.data.owner === current.owner &&
    next.data.name === current.name
    ? null
    : {
        code: "REPOSITORY_CHANGE_NOT_ALLOWED",
        message: "CI may not move a site to another repository",
      };
};

function vaultReferences(values: Record<string, SettingValue>): string[] {
  return Object.values(values).flatMap((value) =>
    settingReferences(value).flatMap((reference) =>
      reference.kind === "vault"
        ? [`${reference.vault}/${reference.secret}`]
        : [],
    ),
  );
}

async function existingReferences(
  db: Database,
  workspace: GithubWorkspace,
): Promise<ReadonlySet<string>> {
  try {
    const settings = await getResource(db, settingsId(workspace));
    return new Set(
      vaultReferences(settingsProperties.parse(settings.properties).values),
    );
  } catch (error) {
    if (error instanceof NotFoundError) return new Set();
    throw error;
  }
}

const checkSettingsWrite: Check = async ({ context, db, workspace }) => {
  if (context.req.method === "DELETE") return null;
  const values = (await writeBody(context)).properties?.values;
  if (values === undefined || values === null) return null;
  const parsed = settingsProperties.shape.values.safeParse(values);
  if (!parsed.success) {
    throw new ValidationError("Not a settings document", "INVALID_BODY");
  }
  const existing = await existingReferences(db, workspace);
  const added = vaultReferences(parsed.data).filter(
    (reference) =>
      !existing.has(reference) &&
      !workspace.vaults.includes(reference.split("/")[0] ?? ""),
  );
  return added.length === 0
    ? null
    : {
        code: "SETTING_REFERENCE_NOT_ALLOWED",
        message: `CI may not add references to ${added.join(", ")}`,
      };
};

const checkDeploy: Check = async ({ context, db, workspace }) => {
  const parsed = deploySiteRequestSchema.safeParse(
    await jsonBody(context, true),
  );
  if (!parsed.success) {
    throw new ValidationError("Not a deploy request", "INVALID_BODY");
  }
  const { ref } = parsed.data;
  if (ref === undefined) return null;
  const site = await currentSite(db, workspace);
  return ref === site.properties.repository.productionBranch
    ? null
    : {
        code: "DEPLOY_REF_NOT_ALLOWED",
        message: "CI may only deploy the production branch",
      };
};

const checkDeploymentList: Check = async ({ context, workspace }) =>
  context.req.query("group") === workspace.group &&
  context.req.query("site") === workspace.site
    ? null
    : FORBIDDEN;

const checkDeployment: Check = async ({ db, workspace }, id) => {
  const deployment = await getDeploymentFeedItem(db, id);
  return deployment.siteId === formatResourceId(siteId(workspace))
    ? null
    : FORBIDDEN;
};

const checkOperation: Check = async ({ db, workspace }, id) => {
  const operation = await getOperation(db, id);
  const site = formatResourceId(siteId(workspace));
  return operation.target === site || operation.target.startsWith(`${site}/`)
    ? null
    : FORBIDDEN;
};

function rulesFor(workspace: GithubWorkspace): Rule[] {
  const group = `/resourceGroups/${workspace.group}`;
  const site = `${group}/providers/Deniz.Web/sites/${workspace.site}`;
  const state = `/tfstate/${workspace.workspace}`;
  const exact = (path: string) => new RegExp(`^${escaped(path)}$`);
  const settings = exact(`${site}/settings/default`);
  const domain = new RegExp(`^${escaped(site)}/domains/${HOSTNAME}$`);
  const readable = GROUP_READABLE_TYPES.map(escaped).join("|");

  return [
    { methods: ["GET"], path: exact(group) },
    { methods: ["GET"], path: exact(site) },
    { methods: ["GET"], path: settings },
    { methods: ["GET"], path: domain },
    {
      methods: ["GET"],
      path: new RegExp(
        `^${escaped(group)}/providers/(?:${readable})/${RESOURCE_NAME}$`,
      ),
    },
    { methods: ["GET", "LOCK", "UNLOCK"], path: exact(state) },
    { methods: ["POST", "PUT"], path: exact(`${state}/lock`) },
    { methods: ["POST", "PUT"], path: exact(`${state}/unlock`) },

    { methods: ["POST"], path: exact(state), applyOnly: true },
    {
      methods: ["PUT", "PATCH"],
      path: exact(site),
      applyOnly: true,
      check: checkSiteWrite,
    },
    {
      methods: ["PUT", "PATCH", "DELETE"],
      path: settings,
      applyOnly: true,
      check: checkSettingsWrite,
    },
    { methods: ["PUT", "PATCH", "DELETE"], path: domain, applyOnly: true },
    {
      methods: ["POST"],
      path: exact(`${site}/deploy`),
      applyOnly: true,
      check: checkDeploy,
    },
    {
      methods: ["GET"],
      path: exact("/deployments"),
      applyOnly: true,
      check: checkDeploymentList,
    },
    {
      methods: ["GET"],
      path: new RegExp(`^/deployments/(${UUID})$`),
      applyOnly: true,
      check: checkDeployment,
    },
    {
      methods: ["GET"],
      path: new RegExp(`^/operations/(${UUID})$`),
      applyOnly: true,
      check: checkOperation,
    },
  ];
}

/** Default deny: a request no rule names is refused, whatever routes exist. */
export async function refuseRequest(request: Request): Promise<Refusal | null> {
  const { context, principal, workspace } = request;
  const { path, method } = context.req;
  if (!path.startsWith(`${PLATFORM_API_PREFIX}/`) || path.includes("%")) {
    return FORBIDDEN;
  }
  const below = path.slice(PLATFORM_API_PREFIX.length);
  for (const rule of rulesFor(workspace)) {
    if (rule.applyOnly && principal.profile !== "apply") continue;
    if (!rule.methods.includes(method)) continue;
    const match = rule.path.exec(below);
    if (!match) continue;
    return rule.check ? rule.check(request, match[1] ?? "") : null;
  }
  return FORBIDDEN;
}

const WITHHELD = "Withheld from CI tokens";

const errorSchema = z.looseObject({ message: z.string() });
const resourceBodySchema = z.looseObject({
  type: z.string(),
  properties: z.record(z.string(), z.unknown()),
  provisioningError: errorSchema.nullable(),
});
const operationBodySchema = z.looseObject({
  status: z.string(),
  target: z.string(),
  error: errorSchema.nullish(),
});
const acceptedBodySchema = z.looseObject({
  operation: operationBodySchema,
  resource: resourceBodySchema.nullable(),
});

function redactResource(resource: z.output<typeof resourceBodySchema>) {
  const { type, properties, provisioningError } = resource;
  const schema = isResourceType(type) ? resourcePropertySchemas[type] : null;
  const known = schema?.safeParse(properties);
  return {
    ...resource,
    properties: known?.success ? known.data : {},
    provisioningError: provisioningError && {
      ...provisioningError,
      message: WITHHELD,
    },
  };
}

function redactOperation(operation: z.output<typeof operationBodySchema>) {
  return operation.error
    ? { ...operation, error: { ...operation.error, message: WITHHELD } }
    : operation;
}

/**
 * Drops what a resource or operation could carry beyond its declared shape:
 * undeclared properties and free-form error text.
 */
export function redactBody(body: unknown): unknown {
  const accepted = acceptedBodySchema.safeParse(body);
  if (accepted.success) {
    const { operation, resource } = accepted.data;
    return {
      ...accepted.data,
      operation: redactOperation(operation),
      resource: resource && redactResource(resource),
    };
  }
  const resource = resourceBodySchema.safeParse(body);
  if (resource.success) return redactResource(resource.data);
  const operation = operationBodySchema.safeParse(body);
  if (operation.success) return redactOperation(operation.data);
  return body;
}
