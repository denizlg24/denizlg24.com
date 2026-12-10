import {
  formatSettingValue,
  type ResourceType,
  resourcePropertySchemas,
  type SettingValue,
} from "@repo/schemas/platform";

/**
 * The one table between platform resource types and the Terraform provider's
 * resources. The provider mirrors it mechanically:
 *
 * - a property `fooBar` is the attribute `foo_bar`; nested objects keep their
 *   shape (keys snake_cased recursively) and are object attributes;
 * - `tags` is `map(string)` and `values` of settings is `map(string)` whose
 *   keys are left exactly as written;
 * - every resource also has `group` and, unless `named` is false, `name`;
 *   children add their parent's name attribute (`parent.attribute`);
 * - `computed` properties are read back, never written in configuration.
 */

export interface TerraformTypeMapping {
  platformType: ResourceType;
  tfType: string;
  /** The parent's name attribute, for child types. */
  parent: { platformType: ResourceType; attribute: string } | null;
  /** False where the provider keys the resource on other attributes. */
  named: boolean;
  /** Property keys (camelCase) the provider only reads. */
  computed: readonly string[];
}

export const TERRAFORM_TYPES: readonly TerraformTypeMapping[] = [
  {
    platformType: "Deniz.Web/sites",
    tfType: "deniz_site",
    parent: null,
    named: true,
    computed: ["pausedAt"],
  },
  {
    platformType: "Deniz.Web/sites/settings",
    tfType: "deniz_site_settings",
    parent: { platformType: "Deniz.Web/sites", attribute: "site" },
    named: false,
    computed: [],
  },
  {
    platformType: "Deniz.Web/sites/domains",
    tfType: "deniz_site_domain",
    parent: { platformType: "Deniz.Web/sites", attribute: "site" },
    named: false,
    computed: ["status", "origin"],
  },
  {
    platformType: "Deniz.Data/postgresDatabases",
    tfType: "deniz_postgres_database",
    parent: null,
    named: true,
    computed: ["database", "username"],
  },
  {
    platformType: "Deniz.Data/mongoDatabases",
    tfType: "deniz_mongo_database",
    parent: null,
    named: true,
    computed: ["database", "username"],
  },
  {
    platformType: "Deniz.Data/redisCaches",
    tfType: "deniz_redis_cache",
    parent: null,
    named: true,
    computed: ["keyPrefix", "username"],
  },
  {
    platformType: "Deniz.Storage/buckets",
    tfType: "deniz_bucket",
    parent: null,
    named: true,
    computed: [],
  },
  {
    platformType: "Deniz.Search/meiliIndexes",
    tfType: "deniz_meili_index",
    parent: null,
    named: true,
    computed: ["keyUid"],
  },
  {
    platformType: "Deniz.KeyVault/vaults",
    tfType: "deniz_key_vault",
    parent: null,
    named: true,
    computed: [],
  },
  {
    platformType: "Deniz.KeyVault/vaults/secrets",
    tfType: "deniz_key_vault_secret",
    parent: {
      platformType: "Deniz.KeyVault/vaults",
      attribute: "vault",
    },
    named: true,
    computed: ["currentVersion"],
  },
  {
    platformType: "Deniz.Scheduler/jobs",
    tfType: "deniz_scheduler_job",
    parent: null,
    named: true,
    computed: ["lastRun", "nextRuns"],
  },
];

export const GROUP_TF_TYPE = "deniz_resource_group";
export const LOCK_TF_TYPE = "deniz_lock";

export function terraformTypeFor(
  platformType: string,
): TerraformTypeMapping | undefined {
  return TERRAFORM_TYPES.find((entry) => entry.platformType === platformType);
}

export function snakeCase(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

export type TerraformValue =
  | string
  | number
  | boolean
  | TerraformValue[]
  | { [key: string]: TerraformValue };

function isRecord(value: object): value is Record<string, object | string> {
  return !Array.isArray(value);
}

function convert(value: unknown): TerraformValue | null {
  if (value === null || value === undefined) return null;
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.flatMap((item: unknown) => {
      const converted = convert(item);
      return converted === null ? [] : [converted];
    });
  }
  if (typeof value === "object" && isRecord(value)) {
    const out: Record<string, TerraformValue> = {};
    for (const [key, inner] of Object.entries(value)) {
      const converted = convert(inner);
      if (converted !== null) out[snakeCase(key)] = converted;
    }
    return out;
  }
  return null;
}

const SETTINGS_TYPE: ResourceType = "Deniz.Web/sites/settings";
export const SETTINGS_TF_TYPE = "deniz_site_settings";
const JOB_TYPE: ResourceType = "Deniz.Scheduler/jobs";
export const JOB_TF_TYPE = "deniz_scheduler_job";

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A job's header values, split like settings: they are the one part of a job
 * that can hold a credential, so plain ones go to a sensitive variable and
 * references stay in the configuration.
 */
export function splitJobHeaders(properties: Record<string, unknown>): {
  plain: Record<string, string>;
  references: Record<string, string>;
} {
  const target = properties.target;
  return splitSettings({
    values: isRecordValue(target) ? target.headers : undefined,
  });
}

/**
 * Configurable attributes of one resource, in schema key order: snake_case
 * names, null properties omitted, computed ones dropped.
 */
export function terraformAttributes(
  platformType: ResourceType,
  properties: Record<string, unknown>,
): Record<string, TerraformValue> {
  const mapping = terraformTypeFor(platformType);
  if (!mapping) return {};
  const attributes: Record<string, TerraformValue> = {};
  for (const key of Object.keys(resourcePropertySchemas[platformType].shape)) {
    if (mapping.computed.includes(key)) continue;
    const raw = properties[key];
    if (platformType === SETTINGS_TYPE && key === "values") {
      attributes.values = settingsMap(raw);
      continue;
    }
    // Header names are left as written and their values may be secrets, so
    // the export adds them back itself.
    const converted = convert(
      platformType === JOB_TYPE && key === "target" && isRecordValue(raw)
        ? Object.fromEntries(
            Object.entries(raw).filter(([field]) => field !== "headers"),
          )
        : raw,
    );
    if (converted !== null) attributes[snakeCase(key)] = converted;
  }
  return attributes;
}

function isSettingValue(value: object): value is SettingValue {
  return "kind" in value;
}

function settingsMap(raw: unknown): Record<string, TerraformValue> {
  const out: Record<string, TerraformValue> = {};
  if (typeof raw !== "object" || raw === null) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "object" && value !== null && isSettingValue(value)) {
      out[key] = formatSettingValue(value);
    }
  }
  return out;
}

/** Settings entries split by whether the value is plain text or a reference. */
export function splitSettings(properties: Record<string, unknown>): {
  plain: Record<string, string>;
  references: Record<string, string>;
} {
  const plain: Record<string, string> = {};
  const references: Record<string, string> = {};
  const raw = properties.values;
  if (typeof raw !== "object" || raw === null) return { plain, references };
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "object" && value !== null && isSettingValue(value)) {
      if (value.kind === "plain") plain[key] = value.value;
      else references[key] = formatSettingValue(value);
    }
  }
  return { plain, references };
}

/** Property keys (camelCase) the manifest must not carry for a type. */
export function readOnlyProperties(
  platformType: ResourceType,
): readonly string[] {
  return terraformTypeFor(platformType)?.computed ?? [];
}
