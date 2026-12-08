import {
  DEFAULT_CPU_LIMIT,
  DEPLOY_BUILDERS,
  DEPLOY_RUNTIMES,
} from "@repo/schemas/cloud";
import type { Resource, Tags } from "@repo/schemas/platform";
import {
  type CreatableType,
  groupProjectSlug,
  mostCommon,
  nameStem,
  PROVISIONABLE_SERVER,
  projectSlugs,
  repositoryCatalog,
  serversInUse,
  suggestPlacement,
} from "./create-model";

export type FieldValue = string | boolean;

export interface Choice {
  value: string;
  label: string;
  /** Right-aligned context: how many siblings use it, why it is off. */
  hint?: string;
  disabled?: boolean;
}

interface FieldBase {
  /** Dotted property path; also the key of the form's value map. */
  path: string;
  label: string;
  mono?: boolean;
  /** Where the default came from, shown beside the field. */
  note?: string;
}

/**
 * `text` is free input; `suggest` is free input that completes from
 * `choices`; `choice` allows only `choices`; numbers are typed as text and
 * parsed when the body is built.
 */
export type CreateField =
  | (FieldBase & {
      kind: "text" | "suggest";
      initial: string;
      /** Empty sends null instead of "". */
      nullable?: boolean;
      choices?: Choice[];
      placeholder?: string;
    })
  | (FieldBase & { kind: "number"; initial: string; nullable?: boolean })
  | (FieldBase & { kind: "choice"; initial: string; choices: Choice[] })
  | (FieldBase & { kind: "toggle"; initial: boolean });

export interface CreateContext {
  group: string;
  groupTags: Readonly<Tags>;
  /** Live top-level resources of the chosen group. */
  siblings: readonly Resource[];
  estate: readonly Resource[];
}

function sitesOf(resources: readonly Resource[]) {
  return resources.flatMap((resource) =>
    resource.type === "Deniz.Web/sites" ? [resource] : [],
  );
}

function countHint(count: number): string | undefined {
  return count > 0 ? `${count}` : undefined;
}

const SOURCE_NOTE = {
  group: "as in this group",
  estate: "as in the estate",
  default: undefined,
} as const;

function siteFields(
  context: CreateContext,
  values: Readonly<Record<string, FieldValue>>,
): CreateField[] {
  const groupSites = sitesOf(context.siblings);
  const estateSites = sitesOf(context.estate);
  const catalog = repositoryCatalog(context.estate);
  const slug = groupProjectSlug(context.siblings);
  const owner =
    mostCommon(groupSites.map((site) => site.properties.repository.owner)) ??
    mostCommon(estateSites.map((site) => site.properties.repository.owner)) ??
    "";
  const chosenOwner =
    typeof values["repository.owner"] === "string"
      ? values["repository.owner"]
      : owner;
  const chosenRepo =
    typeof values["repository.name"] === "string"
      ? values["repository.name"]
      : "";
  const repos = catalog.filter((entry) => entry.owner === chosenOwner);
  const branches =
    catalog.find(
      (entry) => entry.owner === chosenOwner && entry.name === chosenRepo,
    )?.branches ?? [];
  const owners = [...new Set(catalog.map((entry) => entry.owner))];
  const frameworks = [
    ...new Set(
      estateSites.flatMap((site) =>
        site.properties.framework ? [site.properties.framework] : [],
      ),
    ),
  ].sort();
  const builder =
    mostCommon(groupSites.map((site) => site.properties.builder)) ?? "auto";

  return [
    {
      kind: "suggest",
      path: "projectSlug",
      label: "Project",
      mono: true,
      initial: slug ?? nameStem(context.group, context.groupTags),
      note: slug ? "as in this group" : undefined,
      choices: projectSlugs(context.estate).map((value) => ({
        value,
        label: value,
      })),
    },
    {
      kind: "suggest",
      path: "repository.owner",
      label: "Owner",
      mono: true,
      initial: owner,
      choices: owners.map((value) => ({ value, label: value })),
    },
    {
      kind: "suggest",
      path: "repository.name",
      label: "Repository",
      mono: true,
      initial: "",
      choices: repos.map((entry) => ({
        value: entry.name,
        label: entry.name,
        hint: countHint(entry.count),
      })),
    },
    {
      kind: "suggest",
      path: "repository.productionBranch",
      label: "Branch",
      mono: true,
      initial: branches[0] ?? "main",
      choices: (branches.length > 0 ? branches : ["main"]).map((value) => ({
        value,
        label: value,
      })),
    },
    {
      kind: "text",
      path: "rootDirectory",
      label: "Root directory",
      mono: true,
      initial: "",
      nullable: true,
      placeholder: "/",
    },
    {
      kind: "suggest",
      path: "framework",
      label: "Framework",
      initial: "",
      nullable: true,
      placeholder: "detect",
      choices: frameworks.map((value) => ({ value, label: value })),
    },
    {
      kind: "choice",
      path: "builder",
      label: "Builder",
      initial: builder,
      note: builder !== "auto" ? "as in this group" : undefined,
      choices: DEPLOY_BUILDERS.map((value) => ({ value, label: value })),
    },
    {
      kind: "choice",
      path: "runtime",
      label: "Runtime",
      initial: "",
      choices: [
        { value: "", label: "detect" },
        ...DEPLOY_RUNTIMES.map((value) => ({ value, label: value })),
      ],
    },
    {
      kind: "text",
      path: "healthPath",
      label: "Health path",
      mono: true,
      initial: "/",
    },
    {
      kind: "number",
      path: "healthTimeoutMs",
      label: "Health timeout ms",
      initial: "90000",
    },
    {
      kind: "number",
      path: "memoryReservationMb",
      label: "Memory MB",
      initial: "256",
    },
    {
      kind: "number",
      path: "memoryLimitMb",
      label: "Memory limit MB",
      initial: "",
      nullable: true,
    },
    {
      kind: "number",
      path: "cpuLimit",
      label: "CPU limit",
      initial: String(DEFAULT_CPU_LIMIT),
    },
    {
      kind: "toggle",
      path: "autoDeploy",
      label: "Auto deploy",
      initial: true,
    },
    {
      kind: "toggle",
      path: "previewDeploys",
      label: "Previews",
      initial: true,
    },
  ];
}

/**
 * The form for one type, with every default taken from context: the group's
 * siblings first, then the estate, then the API's own default.
 */
export function createFields(
  type: CreatableType,
  context: CreateContext,
  values: Readonly<Record<string, FieldValue>> = {},
): CreateField[] {
  switch (type) {
    case "Deniz.Web/sites":
      return siteFields(context, values);
    case "Deniz.Data/postgresDatabases":
    case "Deniz.Data/mongoDatabases":
    case "Deniz.Data/redisCaches": {
      const { placement, source } = suggestPlacement(
        type,
        context.siblings,
        context.estate,
      );
      return [
        {
          kind: "choice",
          path: "server",
          label: "Server",
          initial: PROVISIONABLE_SERVER,
          choices: serversInUse(type, context.siblings).map(
            ({ server, count }) => ({
              value: server,
              label: server,
              hint:
                server === PROVISIONABLE_SERVER
                  ? countHint(count)
                  : "existing only",
              disabled: server !== PROVISIONABLE_SERVER,
            }),
          ),
        },
        {
          kind: "choice",
          path: "placement",
          label: "Placement",
          initial: placement,
          note: SOURCE_NOTE[source],
          choices: [
            { value: "platform", label: "platform" },
            { value: "host", label: "host" },
          ],
        },
      ];
    }
    case "Deniz.Storage/buckets":
    case "Deniz.Search/meiliIndexes": {
      const slug = groupProjectSlug(context.siblings);
      return [
        {
          kind: "suggest",
          path: type === "Deniz.Storage/buckets" ? "bucket" : "indexPrefix",
          label: "Project",
          mono: true,
          initial: slug ?? "",
          note: slug ? "as in this group" : undefined,
          choices: projectSlugs(context.estate).map((value) => ({
            value,
            label: value,
          })),
        },
      ];
    }
    case "Deniz.KeyVault/vaults":
      return [
        {
          kind: "number",
          path: "softDeleteRetentionDays",
          label: "Retention days",
          initial: "14",
        },
        {
          kind: "toggle",
          path: "purgeProtection",
          label: "Purge protection",
          initial: false,
        },
      ];
  }
}

function parseNumber(text: string): number | string {
  const value = Number(text);
  return text.trim() !== "" && Number.isFinite(value) ? value : text;
}

function setPath(
  target: Record<string, unknown>,
  path: string,
  value: unknown,
): void {
  const [head, ...rest] = path.split(".");
  if (head === undefined) return;
  if (rest.length === 0) {
    target[head] = value;
    return;
  }
  const existing = target[head];
  const child: Record<string, unknown> =
    typeof existing === "object" &&
    existing !== null &&
    !Array.isArray(existing)
      ? { ...existing }
      : {};
  setPath(child, rest.join("."), value);
  target[head] = child;
}

/**
 * The create body's `properties` from the form: every field, at its path.
 * A number that does not parse stays text, so the API schema names it; an
 * empty nullable field is null; an empty choice is null.
 */
export function buildProperties(
  fields: readonly CreateField[],
  values: Readonly<Record<string, FieldValue>>,
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const field of fields) {
    const raw = values[field.path] ?? field.initial;
    let value: unknown;
    switch (field.kind) {
      case "toggle":
        value = raw === true;
        break;
      case "number": {
        const text = typeof raw === "string" ? raw : "";
        value = text === "" && field.nullable ? null : parseNumber(text);
        break;
      }
      case "choice":
        value = raw === "" ? null : raw;
        break;
      default: {
        const text = typeof raw === "string" ? raw : "";
        value = text === "" && field.nullable ? null : text;
      }
    }
    setPath(properties, field.path, value);
  }
  return properties;
}
