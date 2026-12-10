import {
  bucketProperties,
  type DataServer,
  dataPlacementSchema,
  dataServerSchema,
  meiliIndexProperties,
  putVaultRequestSchema,
  type Resource,
  type ResourceType,
  resourceNameSchema,
  siteCreateProperties,
  type Tags,
  tagsSchema,
} from "@repo/schemas/platform";
import { z } from "zod";

/** Types the console can create: those a provider (or the vault route) writes. */
export const CREATABLE_TYPES = [
  "Deniz.Web/sites",
  "Deniz.Data/postgresDatabases",
  "Deniz.Data/mongoDatabases",
  "Deniz.Data/redisCaches",
  "Deniz.Storage/buckets",
  "Deniz.Search/meiliIndexes",
  "Deniz.KeyVault/vaults",
] as const satisfies readonly ResourceType[];
export type CreatableType = (typeof CREATABLE_TYPES)[number];

export function isCreatableType(value: string): value is CreatableType {
  return CREATABLE_TYPES.some((type) => type === value);
}

export const CREATE_LABEL: Record<CreatableType, string> = {
  "Deniz.Web/sites": "Site",
  "Deniz.Data/postgresDatabases": "Postgres database",
  "Deniz.Data/mongoDatabases": "Mongo database",
  "Deniz.Data/redisCaches": "Redis cache",
  "Deniz.Storage/buckets": "Bucket",
  "Deniz.Search/meiliIndexes": "Search index",
  "Deniz.KeyVault/vaults": "Vault",
};

/** Types with a create page of their own rather than the generic field form. */
export const CUSTOM_CREATE_TYPES = [
  "Deniz.Scheduler/jobs",
] as const satisfies readonly ResourceType[];

/** Everything "New" offers: the generic form's types, then the custom ones. */
export type NewType = CreatableType | (typeof CUSTOM_CREATE_TYPES)[number];
export const NEW_TYPES: readonly NewType[] = [
  ...CREATABLE_TYPES,
  ...CUSTOM_CREATE_TYPES,
];

export const NEW_LABEL: Record<NewType, string> = {
  ...CREATE_LABEL,
  "Deniz.Scheduler/jobs": "Job",
};

/**
 * groups.yaml's naming rule (postgres -db, mongo -mongo, redis -cache, s3
 * -bucket, meilisearch -search), plus -kv for vaults as the estate names them.
 * A site is named for its product alone.
 */
export const NAME_SUFFIX: Record<CreatableType, string> = {
  "Deniz.Web/sites": "",
  "Deniz.Data/postgresDatabases": "-db",
  "Deniz.Data/mongoDatabases": "-mongo",
  "Deniz.Data/redisCaches": "-cache",
  "Deniz.Storage/buckets": "-bucket",
  "Deniz.Search/meiliIndexes": "-search",
  "Deniz.KeyVault/vaults": "-kv",
};

const NAME_MAX = 63;

/**
 * The stem every name in a group starts from: the `product` tag, with the
 * `stage` tag appended unless it is `prod`; the group's own name when it has
 * no product tag.
 */
export function nameStem(group: string, tags: Readonly<Tags>): string {
  const product = tags.product?.trim();
  if (!product) return group;
  const stage = tags.stage?.trim();
  return stage && stage !== "prod" ? `${product}-${stage}` : product;
}

function isValidName(name: string): boolean {
  return resourceNameSchema.safeParse(name).success;
}

/**
 * A free name for a new resource: stem + type suffix, then `-2`, `-3`, … while
 * `taken` holds it. Empty when no valid name can be formed from the stem.
 */
export function suggestName(
  type: CreatableType,
  group: string,
  tags: Readonly<Tags>,
  taken: ReadonlySet<string>,
): string {
  const base = `${nameStem(group, tags)}${NAME_SUFFIX[type]}`.slice(
    0,
    NAME_MAX,
  );
  if (!isValidName(base)) return "";
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n += 1) {
    const suffix = `-${n}`;
    const candidate = `${base.slice(0, NAME_MAX - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return "";
}

/** A group name from product and stage tags: `shortn` + `staging`. */
export function suggestGroupName(
  tags: Readonly<Tags>,
  taken: ReadonlySet<string>,
): string {
  const product = tags.product?.trim();
  if (!product) return "";
  const stage = tags.stage?.trim();
  const base = stage ? `${product}-${stage}` : product;
  if (!isValidName(base) || taken.has(base)) return "";
  return base;
}

export type NameCheck =
  | { status: "empty" }
  | { status: "invalid"; message: string }
  | { status: "taken" }
  | { status: "ok" };

/** The API's name pattern, then uniqueness against the names already in use. */
export function checkName(name: string, taken: ReadonlySet<string>): NameCheck {
  if (name === "") return { status: "empty" };
  const parsed = resourceNameSchema.safeParse(name);
  if (!parsed.success) {
    return {
      status: "invalid",
      message: parsed.error.issues[0]?.message ?? "Invalid name",
    };
  }
  return taken.has(name) ? { status: "taken" } : { status: "ok" };
}

/**
 * The value that occurs most often; on a tie, the one that reached the top
 * count first. Null for an empty list.
 */
export function mostCommon<T>(values: readonly T[]): T | null {
  const counts = new Map<T, number>();
  let best: T | null = null;
  let bestCount = 0;
  for (const value of values) {
    const count = (counts.get(value) ?? 0) + 1;
    counts.set(value, count);
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

/**
 * Only the shared engine is provisioned by the data provider; a dedicated
 * server exists only for resources the backfill brought in.
 */
export const PROVISIONABLE_SERVER: DataServer = "shared";

export type Placement = "platform" | "host";
export type SuggestionSource = "group" | "estate" | "default";

function dataPlacements(resources: readonly Resource[], type: ResourceType) {
  return resources.flatMap((resource): Placement[] => {
    if (resource.type !== type) return [];
    if (
      resource.type === "Deniz.Data/postgresDatabases" ||
      resource.type === "Deniz.Data/mongoDatabases" ||
      resource.type === "Deniz.Data/redisCaches"
    ) {
      return resource.properties.server === PROVISIONABLE_SERVER
        ? [resource.properties.placement]
        : [];
    }
    return [];
  });
}

/**
 * Placement for a new data resource: what the group's shared-engine siblings
 * of the same type use, else what the estate uses, else `platform`.
 */
export function suggestPlacement(
  type: ResourceType,
  siblings: readonly Resource[],
  estate: readonly Resource[],
): { placement: Placement; source: SuggestionSource } {
  const fromGroup = mostCommon(dataPlacements(siblings, type));
  if (fromGroup) return { placement: fromGroup, source: "group" };
  const fromEstate = mostCommon(dataPlacements(estate, type));
  if (fromEstate) return { placement: fromEstate, source: "estate" };
  return { placement: "platform", source: "default" };
}

/** Servers the type's siblings run on, `shared` first, with counts. */
export function serversInUse(
  type: ResourceType,
  siblings: readonly Resource[],
): { server: string; count: number }[] {
  const counts = new Map<string, number>([[PROVISIONABLE_SERVER, 0]]);
  for (const resource of siblings) {
    if (resource.type !== type) continue;
    if (
      resource.type === "Deniz.Data/postgresDatabases" ||
      resource.type === "Deniz.Data/mongoDatabases" ||
      resource.type === "Deniz.Data/redisCaches"
    ) {
      const { server } = resource.properties;
      counts.set(server, (counts.get(server) ?? 0) + 1);
    }
  }
  return [...counts].map(([server, count]) => ({ server, count }));
}

export interface RepositoryEntry {
  owner: string;
  name: string;
  /** Production branches seen for this repository, most used first. */
  branches: string[];
  /** Sites built from it. */
  count: number;
}

/** Every repository the estate's sites build from, most used first. */
export function repositoryCatalog(
  resources: readonly Resource[],
): RepositoryEntry[] {
  const byRepo = new Map<
    string,
    { owner: string; name: string; branches: string[]; count: number }
  >();
  for (const resource of resources) {
    if (resource.type !== "Deniz.Web/sites") continue;
    const { owner, name, productionBranch } = resource.properties.repository;
    const key = `${owner}/${name}`;
    const entry = byRepo.get(key) ?? { owner, name, branches: [], count: 0 };
    entry.count += 1;
    entry.branches.push(productionBranch);
    byRepo.set(key, entry);
  }
  return [...byRepo.values()]
    .map((entry) => {
      const tally = new Map<string, number>();
      for (const branch of entry.branches) {
        tally.set(branch, (tally.get(branch) ?? 0) + 1);
      }
      return {
        ...entry,
        branches: [...tally]
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .map(([branch]) => branch),
      };
    })
    .sort(
      (a, b) =>
        b.count - a.count ||
        `${a.owner}/${a.name}`.localeCompare(`${b.owner}/${b.name}`),
    );
}

/** Project slugs named by sites and endpoints, most used first. */
export function projectSlugs(resources: readonly Resource[]): string[] {
  const counts = new Map<string, number>();
  for (const resource of resources) {
    const slug =
      resource.type === "Deniz.Web/sites" ||
      resource.type === "Deniz.External/endpoints"
        ? resource.properties.projectSlug
        : null;
    if (slug) counts.set(slug, (counts.get(slug) ?? 0) + 1);
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([slug]) => slug);
}

/** The project slug a group's sites share, if any. */
export function groupProjectSlug(siblings: readonly Resource[]): string | null {
  return mostCommon(
    siblings.flatMap((resource) =>
      resource.type === "Deniz.Web/sites"
        ? [resource.properties.projectSlug]
        : [],
    ),
  );
}

const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
const BRANCH_PATTERN = /^(?!\/|.*\/\/|.*\.\.|.*\/$)[^\s~^:?*[\\]{1,255}$/;

/** Free-text repository checks, for when no known repository matches. */
export function repositoryIssue(
  field: "owner" | "name" | "branch",
  value: string,
): string | null {
  if (value === "") return "Required";
  switch (field) {
    case "owner":
      return OWNER_PATTERN.test(value) ? null : "Not a GitHub owner";
    case "name":
      return REPO_PATTERN.test(value) ? null : "Not a repository name";
    case "branch":
      return BRANCH_PATTERN.test(value) ? null : "Not a branch name";
  }
}

const dataCreateProperties = z.object({
  server: dataServerSchema,
  placement: dataPlacementSchema,
});

/**
 * The schema a create's properties must satisfy before a provider sees them:
 * the API's own zod schemas. Vault properties nest under `properties` in the
 * vault route's body, so their issue paths drop that first segment.
 */
function createSchemaFor(type: CreatableType): z.ZodType {
  switch (type) {
    case "Deniz.Web/sites":
      return siteCreateProperties;
    case "Deniz.Data/postgresDatabases":
    case "Deniz.Data/mongoDatabases":
    case "Deniz.Data/redisCaches":
      return dataCreateProperties;
    case "Deniz.Storage/buckets":
      return bucketProperties;
    case "Deniz.Search/meiliIndexes":
      return meiliIndexProperties.pick({ indexPrefix: true });
    case "Deniz.KeyVault/vaults":
      return putVaultRequestSchema.shape.properties.unwrap();
  }
}

/**
 * Field issues for a create's properties and tags, keyed by dotted path
 * (`repository.owner`, `tags`): empty when the body would pass the API's
 * schema. The first issue per path wins.
 */
export function createIssues(
  type: CreatableType,
  properties: Record<string, unknown>,
  tags: Readonly<Tags>,
): Record<string, string> {
  const issues: Record<string, string> = {};
  const parsed = createSchemaFor(type).safeParse(properties);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const path = issue.path.map(String).join(".") || "properties";
      issues[path] ??= issue.message;
    }
  }
  const tagged = tagsSchema.safeParse(tags);
  if (!tagged.success) {
    issues.tags = tagged.error.issues[0]?.message ?? "Invalid tags";
  }
  return issues;
}
