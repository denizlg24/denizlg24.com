import {
  type Database,
  NotFoundError,
  ValidationError,
} from "@repo/cloud-core";
import {
  checkIfMatch,
  classifyLiteral,
  findResourceRecord,
  getDeploymentFeedItem,
  getOperation,
  stableJson,
} from "@repo/cloud-core/platform";
import {
  formatEtag,
  formatResourceId,
  GITHUB_DEV_ENVIRONMENT,
  GITHUB_DEV_MAX_LIMIT_MB,
  GITHUB_DEV_MAX_RESERVATION_MB,
  GITHUB_WITHHELD_VALUE,
  type GithubTokenProfile,
  githubDevState,
  isResourceType,
  type ParsedResourceId,
  PLATFORM_API_PREFIX,
  parseSettingValue,
  propertiesInputSchema,
  putSiteEnvironmentRequestSchema,
  resourcePropertySchemas,
  settingsProperties,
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
    | "SITE_PROPERTY_NOT_ALLOWED"
    | "WITHHELD_VALUE_REFUSED";
  message: string;
}

const FORBIDDEN: Refusal = {
  code: "GITHUB_TOKEN_FORBIDDEN",
  message: "This token may not make that request",
};

const RESOURCE_NAME = "[a-z][a-z0-9-]{1,62}";
// Dotted, so no bare name is taken for a hostname.
const HOSTNAME = "(?=[a-z0-9.-]{3,253}$)[a-z0-9][a-z0-9-]*(?:\\.[a-z0-9-]+)+";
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

const READERS: readonly GithubTokenProfile[] = ["plan", "apply"];
const APPLY: readonly GithubTokenProfile[] = ["apply"];
const DEPLOYERS: readonly GithubTokenProfile[] = ["apply", "dev"];
const DEV: readonly GithubTokenProfile[] = ["dev"];

interface Rule {
  methods: readonly string[];
  /** Matched against the whole path below `/platform/v1`. */
  path: RegExp;
  /** Absent admits `plan` and `apply`; `dev` is only ever named. */
  profiles?: readonly GithubTokenProfile[];
  check?: Check;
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

/**
 * Holds the write to the row a check compared against: the pipeline verifies
 * the etag under a row lock, whether or not the caller sent one. A PATCH
 * without `If-Match` stays the pipeline's to refuse.
 */
function pinToRow(context: Context, row: { etag: number }): void {
  checkIfMatch(row, context.req.header("if-match"));
  if (context.req.method === "PUT" || context.req.header("if-match")) {
    context.set("pinnedWrite", { ifMatch: formatEtag(row.etag) });
  }
}

const siteStateSchema = z.looseObject({
  repository: z.object({
    owner: z.string(),
    name: z.string(),
    productionBranch: z.string(),
  }),
  autoDeploy: z.boolean(),
  previewDeploys: z.boolean(),
  productionTrigger: z.string().default("push"),
});

const repositoryPatchSchema = z.object({
  owner: z.string(),
  name: z.string(),
  productionBranch: z.string(),
});

const checkSiteWrite: Check = async ({ context, db, workspace }) => {
  // Creating a site picks its project, and with it that project's bindings.
  const { row } = await findResourceRecord(db, siteId(workspace));
  if (row.backingId === null) return FORBIDDEN;
  const body = await writeBody(context);
  if (body.settings !== undefined) return FORBIDDEN;
  pinToRow(context, row);
  const current = siteStateSchema.parse(row.properties);
  const next = body.properties ?? {};

  if (next.repository !== undefined) {
    const repository = repositoryPatchSchema.safeParse(next.repository);
    const unchanged =
      repository.success &&
      repository.data.owner === current.repository.owner &&
      repository.data.name === current.repository.name &&
      repository.data.productionBranch === current.repository.productionBranch;
    if (!unchanged) {
      return {
        code: "REPOSITORY_CHANGE_NOT_ALLOWED",
        message: "CI may not change a site's repository or production branch",
      };
    }
  }

  const previews =
    next.previewDeploys === undefined
      ? current.previewDeploys
      : next.previewDeploys !== false;
  const refused = [
    next.productionTrigger !== undefined &&
      next.productionTrigger !== current.productionTrigger &&
      "productionTrigger",
    previews && !current.previewDeploys && "previewDeploys",
    // With previews allowed, resuming automatic builds is what starts them.
    previews &&
      !current.autoDeploy &&
      next.autoDeploy !== undefined &&
      next.autoDeploy !== false &&
      "autoDeploy",
  ].filter((name) => name !== false);
  return refused.length === 0
    ? null
    : {
        code: "SITE_PROPERTY_NOT_ALLOWED",
        message: `CI may not change ${refused.join(", ")}`,
      };
};

async function currentSettings(db: Database, workspace: GithubWorkspace) {
  try {
    return await findResourceRecord(db, settingsId(workspace));
  } catch (error) {
    if (error instanceof NotFoundError) return null;
    throw error;
  }
}

const checkSettingsWrite: Check = async ({ context, db, workspace }) => {
  if (context.req.method === "DELETE") return null;
  const record = await currentSettings(db, workspace);
  if (record) {
    pinToRow(context, record.row);
  } else if (context.req.method === "PUT") {
    context.set("pinnedWrite", { ifNoneMatch: "*" });
  }
  const values = (await writeBody(context)).properties?.values;
  if (values === undefined) return null;
  const parsed = settingsProperties.shape.values.safeParse(values);
  if (!parsed.success) {
    throw new ValidationError("Not a settings document", "INVALID_BODY");
  }
  const existing = record
    ? settingsProperties.parse(record.row.properties).values
    : {};
  // Compared as sent: a field the schema would strip, a version say, still
  // makes it a different reference.
  const sent = z.record(z.string(), z.unknown()).parse(values);
  const added = Object.entries(parsed.data)
    .filter(([key, value]) =>
      value.kind === "plain"
        ? // Stored as text, read back by the console and Terraform as a reference.
          parseSettingValue(value.value).kind !== "plain"
        : !Object.hasOwn(existing, key) ||
          stableJson(existing[key]) !== stableJson(sent[key]),
    )
    .map(([key]) => key);
  return added.length === 0
    ? null
    : {
        code: "SETTING_REFERENCE_NOT_ALLOWED",
        message: `CI may not add or move a reference: ${added.join(", ")}`,
      };
};

/** Dev is ungated, so a merge must not be able to fill the host through it. */
const checkDevEnvironmentWrite: Check = async ({ context }) => {
  const body = putSiteEnvironmentRequestSchema.safeParse(
    await jsonBody(context, true),
  );
  if (!body.success) {
    throw new ValidationError("Not an environment", "INVALID_BODY");
  }
  const { memoryReservationMb, memoryLimitMb } = body.data;
  return memoryReservationMb !== null &&
    memoryReservationMb <= GITHUB_DEV_MAX_RESERVATION_MB &&
    (memoryLimitMb ?? 0) <= GITHUB_DEV_MAX_LIMIT_MB
    ? null
    : {
        code: "SITE_PROPERTY_NOT_ALLOWED",
        message: `The ${GITHUB_DEV_ENVIRONMENT} environment sets a reservation of at most ${GITHUB_DEV_MAX_RESERVATION_MB} MB and a limit of at most ${GITHUB_DEV_MAX_LIMIT_MB} MB`,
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
  const devState = `/tfstate/${githubDevState(workspace.workspace)}`;
  const exact = (path: string) => new RegExp(`^${escaped(path)}$`);
  const settings = exact(`${site}/settings/default`);
  const environment = exact(`${site}/environments/${GITHUB_DEV_ENVIRONMENT}`);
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

    { methods: ["POST"], path: exact(state), profiles: APPLY },
    {
      methods: ["PUT", "PATCH"],
      path: exact(site),
      profiles: APPLY,
      check: checkSiteWrite,
    },
    {
      methods: ["PUT", "PATCH", "DELETE"],
      path: settings,
      profiles: APPLY,
      check: checkSettingsWrite,
    },
    { methods: ["PUT", "PATCH", "DELETE"], path: domain, profiles: APPLY },
    {
      methods: ["POST"],
      path: exact(`${site}/deploy`),
      profiles: DEPLOYERS,
    },
    { methods: ["GET"], path: environment, profiles: DEV },
    {
      methods: ["PUT"],
      path: environment,
      profiles: DEV,
      check: checkDevEnvironmentWrite,
    },
    {
      methods: ["GET", "POST", "LOCK", "UNLOCK"],
      path: exact(devState),
      profiles: DEV,
    },
    {
      methods: ["POST", "PUT"],
      path: exact(`${devState}/lock`),
      profiles: DEV,
    },
    {
      methods: ["POST", "PUT"],
      path: exact(`${devState}/unlock`),
      profiles: DEV,
    },
    {
      methods: ["GET"],
      path: exact("/deployments"),
      profiles: APPLY,
      check: checkDeploymentList,
    },
    {
      methods: ["GET"],
      path: new RegExp(`^/deployments/(${UUID})$`),
      profiles: DEPLOYERS,
      check: checkDeployment,
    },
    {
      methods: ["GET"],
      path: new RegExp(`^/operations/(${UUID})$`),
      profiles: APPLY,
      check: checkOperation,
    },
  ];
}

function carriesWithheldValue(body: unknown): boolean {
  if (typeof body === "string") return body.includes(GITHUB_WITHHELD_VALUE);
  if (typeof body !== "object" || body === null) return false;
  return Object.values(body).some(carriesWithheldValue);
}

/** Default deny: a request no rule names is refused, whatever routes exist. */
export async function refuseRequest(request: Request): Promise<Refusal | null> {
  const { context, principal, workspace } = request;
  const { path, method } = context.req;
  // `path` arrives decoded, so an encoded one is only visible in the URL.
  if (
    !path.startsWith(`${PLATFORM_API_PREFIX}/`) ||
    new URL(context.req.url).pathname.includes("%")
  ) {
    return FORBIDDEN;
  }
  const below = path.slice(PLATFORM_API_PREFIX.length);
  for (const rule of rulesFor(workspace)) {
    if (!(rule.profiles ?? READERS).includes(principal.profile)) continue;
    if (!rule.methods.includes(method)) continue;
    const match = rule.path.exec(below);
    if (!match) continue;
    // State records what was read, marker included; nothing else may carry it.
    if (
      context.req.method !== "GET" &&
      !below.startsWith("/tfstate/") &&
      carriesWithheldValue(await jsonBody(context, true))
    ) {
      return {
        code: "WITHHELD_VALUE_REFUSED",
        message: "A withheld value cannot be written back",
      };
    }
    return rule.check ? rule.check(request, match[1] ?? "") : null;
  }
  return FORBIDDEN;
}

const WITHHELD = "Withheld from CI tokens";

// A name that says public is shipped to browsers, whatever else it says.
const PUBLIC_NAME =
  /^(NEXT_PUBLIC|EXPO_PUBLIC|VITE|PUBLIC)_|(^|_)PUBLIC_KEY($|_)/i;

function withheld(key: string, value: string): boolean {
  if (parseSettingValue(value).kind !== "plain") return false;
  const { reasons } = classifyLiteral(key, value);
  return reasons.some((reason) => reason !== "key" || !PUBLIC_NAME.test(key));
}

/** Plain setting values the caller sent in this request, by key. */
export async function sentPlainValues(
  context: Context,
): Promise<ReadonlyMap<string, string>> {
  if (context.req.method === "GET") return new Map();
  const body = writeBodySchema.safeParse(await jsonBody(context, true));
  const values = settingsProperties.shape.values.safeParse(
    body.success ? body.data.properties?.values : undefined,
  );
  if (!values.success) return new Map();
  return new Map(
    Object.entries(values.data).flatMap(([key, value]) =>
      value.kind === "plain" ? [[key, value.value] as const] : [],
    ),
  );
}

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

type Sent = ReadonlyMap<string, string>;

function redactProperties(
  type: string,
  properties: Record<string, unknown>,
  sent: Sent,
): unknown {
  if (type === "Deniz.Web/sites/settings") {
    const parsed = settingsProperties.safeParse(properties);
    if (!parsed.success) return { values: {} };
    return {
      values: Object.fromEntries(
        Object.entries(parsed.data.values).map(([key, value]) => [
          key,
          value.kind === "plain" &&
          sent.get(key) !== value.value &&
          withheld(key, value.value)
            ? { kind: "plain", value: GITHUB_WITHHELD_VALUE }
            : value,
        ]),
      ),
    };
  }
  const schema = isResourceType(type) ? resourcePropertySchemas[type] : null;
  const known = schema?.safeParse(properties);
  return known?.success ? known.data : {};
}

function redactResource(
  resource: z.output<typeof resourceBodySchema>,
  sent: Sent,
) {
  const { type, properties, provisioningError } = resource;
  return {
    ...resource,
    properties: redactProperties(type, properties, sent),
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
 * undeclared properties, free-form error text and secret-looking settings.
 */
export function redactBody(body: unknown, sent: Sent): unknown {
  const accepted = acceptedBodySchema.safeParse(body);
  if (accepted.success) {
    const { operation, resource } = accepted.data;
    return {
      ...accepted.data,
      operation: redactOperation(operation),
      resource: resource && redactResource(resource, sent),
    };
  }
  const resource = resourceBodySchema.safeParse(body);
  if (resource.success) return redactResource(resource.data, sent);
  const operation = operationBodySchema.safeParse(body);
  if (operation.success) return redactOperation(operation.data);
  return body;
}

const stateSchema = z.looseObject({
  resources: z.array(
    z.looseObject({
      type: z.string(),
      instances: z
        .array(
          z.looseObject({
            attributes: z.record(z.string(), z.unknown()).nullish(),
          }),
        )
        .optional(),
    }),
  ),
});

/** The state with secret-looking settings replaced, or null when it has none. */
export function redactState(state: unknown): unknown {
  const parsed = stateSchema.safeParse(state);
  if (!parsed.success) return null;
  let found = false;
  const resources = parsed.data.resources.map((resource) => {
    if (resource.type !== "deniz_site_settings") return resource;
    return {
      ...resource,
      instances: resource.instances?.map((instance) => {
        const values = z
          .record(z.string(), z.unknown())
          .safeParse(instance.attributes?.values);
        if (!values.success) return instance;
        const redacted = Object.entries(values.data).map(([key, value]) => {
          if (typeof value !== "string" || !withheld(key, value)) {
            return [key, value];
          }
          found = true;
          return [key, GITHUB_WITHHELD_VALUE];
        });
        return {
          ...instance,
          attributes: {
            ...instance.attributes,
            values: Object.fromEntries(redacted),
          },
        };
      }),
    };
  });
  return found ? { ...parsed.data, resources } : null;
}
