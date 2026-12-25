import { createHash } from "node:crypto";

import { parseBindingReference } from "@repo/schemas/cloud";
import { type SettingValue, settingReferences } from "@repo/schemas/platform";

import type { Database } from "../db";
import type { DeployEnvVarRow } from "../db/schema";
import {
  type ResolveDeploymentEnvOptions,
  type ResolvedDeploymentEnv,
  referencesForRow,
  resolveDeploymentEnv,
} from "../deploy/env";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import {
  findReferencedResource,
  type ReferenceSlot,
  type ResourceReader,
  referenceSiteOf,
  resourceHasProperty,
} from "./resource-references";
import {
  readSlotDocuments,
  type SettingsSlotRef,
  type SlotDocuments,
} from "./settings";

export type SecretReader = (vault: string, secret: string) => Promise<string>;

export interface ResolvePlatformEnvOptions extends ResolveDeploymentEnvOptions {
  /** The settings this slot reads, key to value. */
  settings: Readonly<Record<string, SettingValue>>;
  readSecret: SecretReader;
  /** Absent, every resource reference is unresolvable. */
  readResource?: ResourceReader;
  /** Keys from the slot's own document; absent means none are. */
  ownKeys?: ReadonlySet<string>;
}

export class PlatformSettingError extends ValidationError {
  readonly keys: readonly string[];
  /** A reader failed, so the setting is not known to be unresolvable. */
  readonly fault: boolean;

  constructor(
    message: string,
    code: string,
    keys: readonly string[],
    fault = false,
  ) {
    super(message, code);
    this.keys = keys;
    this.fault = fault;
  }
}

/** What `@resource(...)` has no name for yet. */
const PROVIDED_NAMESPACES = new Set([
  "deployment",
  "project",
  "s3",
  "search.meilisearch",
]);

/**
 * A legacy row the platform source still honours: a binding, or a template,
 * made only of values the platform provides per deployment and that no setting
 * can express. Literals and database bindings are settings' business.
 */
export function isProvidedEnvRow(row: DeployEnvVarRow): boolean {
  const references = referencesForRow(row);
  return (
    references.length > 0 &&
    references.every((reference) => {
      const namespace = parseBindingReference(reference)?.namespace;
      return namespace !== undefined && PROVIDED_NAMESPACES.has(namespace);
    })
  );
}

async function resolveTemplate(
  template: string,
  readResource: ResourceReader,
  ownDocument: boolean,
): Promise<string | null> {
  let rendered = template;
  for (const reference of settingReferences({ kind: "template", template })) {
    if (reference.kind !== "resource") continue;
    const value = await readResource(
      reference.resource,
      reference.property,
      ownDocument,
    );
    if (value === null) return null;
    const token = `\${@resource(${reference.resource}).${reference.property}}`;
    rendered = rendered.split(token).join(value);
  }
  return rendered;
}

/**
 * Errors name keys only: a reader's own message may carry a vault, a resource
 * or a connection string.
 */
async function resolveSettings(
  options: Pick<
    ResolvePlatformEnvOptions,
    "settings" | "readSecret" | "readResource" | "ownKeys"
  >,
): Promise<Map<string, string>> {
  const readResource = options.readResource ?? (async () => null);
  const resolved = new Map<string, string>();
  const unresolvable: string[] = [];
  const unreadable: string[] = [];
  let fault = false;
  for (const [key, setting] of Object.entries(options.settings).sort(
    ([a], [b]) => a.localeCompare(b),
  )) {
    if (setting.kind === "plain") {
      resolved.set(key, setting.value);
    } else if (setting.kind === "vault") {
      try {
        resolved.set(
          key,
          await options.readSecret(setting.vault, setting.secret),
        );
      } catch (error) {
        unreadable.push(key);
        // The reader refuses a secret that is absent or unusable with these.
        fault ||= !(
          error instanceof NotFoundError || error instanceof ConflictError
        );
      }
    } else {
      const own = options.ownKeys?.has(key) ?? false;
      let value: string | null = null;
      try {
        value =
          setting.kind === "resource"
            ? await readResource(setting.resource, setting.property, own)
            : await resolveTemplate(setting.template, readResource, own);
      } catch {
        fault = true;
      }
      if (value === null) unresolvable.push(key);
      else resolved.set(key, value);
    }
  }
  if (unresolvable.length > 0) {
    throw new PlatformSettingError(
      `Resource references could not be resolved for: ${unresolvable.join(", ")}`,
      "PLATFORM_SETTING_UNRESOLVABLE",
      unresolvable,
      fault,
    );
  }
  if (unreadable.length > 0) {
    throw new PlatformSettingError(
      `Vault secrets could not be read for: ${unreadable.join(", ")}`,
      "PLATFORM_SETTING_UNREADABLE",
      unreadable,
      fault,
    );
  }
  return resolved;
}

/**
 * What a deployment of a `platform` site resolves. Refuses a site with no
 * `default` document rather than starting a container with next to nothing. An
 * isolated environment never reads `default`, and may have no settings at all.
 */
export async function requireSlotDocuments(
  db: Database,
  targetId: string,
  slot: SettingsSlotRef,
): Promise<SlotDocuments> {
  const documents = await readSlotDocuments(db, targetId, slot);
  if (!documents.hasDefault && !slot.isolated) {
    throw new PlatformSettingError(
      "This site reads its environment from the platform and has no default settings document",
      "PLATFORM_SETTINGS_MISSING",
      [],
    );
  }
  return documents;
}

/**
 * The deploy pre-flight: every resource a slot's settings read is in reach of
 * that slot. No value is read.
 */
export async function assertSlotReferences(
  db: Database,
  targetId: string,
  settings: Readonly<Record<string, SettingValue>>,
  slot: ReferenceSlot,
  ownKeys: ReadonlySet<string> = new Set(),
): Promise<void> {
  const site = await referenceSiteOf(db, targetId);
  const unresolvable: string[] = [];
  for (const [key, setting] of Object.entries(settings).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    for (const reference of settingReferences(setting)) {
      if (reference.kind !== "resource") continue;
      const resource = site
        ? await findReferencedResource(db, site, reference.resource, {
            ...slot,
            ownDocument: ownKeys.has(key),
          })
        : null;
      if (
        !resource ||
        !resourceHasProperty(resource.kind, reference.property)
      ) {
        unresolvable.push(key);
        break;
      }
    }
  }
  if (unresolvable.length > 0) {
    throw new PlatformSettingError(
      `Resource references could not be resolved for: ${unresolvable.join(", ")}`,
      "PLATFORM_SETTING_UNRESOLVABLE",
      unresolvable,
    );
  }
}

/**
 * The environment of a `platform` site: its settings, plus the provided legacy
 * rows. Legacy literals, database bindings and Envoy are not read, so a key
 * removed from the settings is gone.
 */
export async function resolvePlatformDeploymentEnv(
  options: ResolvePlatformEnvOptions,
): Promise<ResolvedDeploymentEnv> {
  const settings = await resolveSettings(options);
  const provided = await resolveDeploymentEnv({
    ...options,
    envoy: undefined,
    rows: options.rows.filter(
      (row) => isProvidedEnvRow(row) && !settings.has(row.key),
    ),
  });
  const env = { ...provided.env, ...Object.fromEntries(settings) };
  return { env, keys: Object.keys(env).sort() };
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export interface EnvDiff {
  identical: boolean;
  /** In the legacy environment only. */
  missing: string[];
  /** In the platform environment only. */
  extra: string[];
  /** In both with different values. */
  different: string[];
}

/** Compares `key -> sha256(value)` maps; values themselves are never kept. */
export function compareEnvironments(
  legacy: Readonly<Record<string, string>>,
  platform: Readonly<Record<string, string>>,
): EnvDiff {
  const missing: string[] = [];
  const different: string[] = [];
  for (const key of Object.keys(legacy).sort()) {
    const other = platform[key];
    const own = legacy[key];
    if (other === undefined) missing.push(key);
    else if (own !== undefined && sha256Hex(own) !== sha256Hex(other)) {
      different.push(key);
    }
  }
  const extra = Object.keys(platform)
    .filter((key) => !(key in legacy))
    .sort();
  return {
    identical: missing.length + extra.length + different.length === 0,
    missing,
    extra,
    different,
  };
}

export type ShadowResolution =
  | { status: "compared"; diff: EnvDiff; keyCount: number }
  | { status: "legacy-failed"; error: string }
  | { status: "platform-failed"; error: string; keys: readonly string[] };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Resolution failed";
}

/**
 * P4: renders both environments for the same deployment and reports the
 * difference. Nothing is served and nothing is persisted; the report carries
 * key names only. A failure in either resolver is a result, not an exception,
 * so one broken site does not stop a sweep over the rest.
 */
export async function shadowResolveDeploymentEnv(
  options: ResolvePlatformEnvOptions,
): Promise<ShadowResolution> {
  let legacy: ResolvedDeploymentEnv;
  try {
    legacy = await resolveDeploymentEnv(options);
  } catch (error) {
    return { status: "legacy-failed", error: errorMessage(error) };
  }
  let platform: ResolvedDeploymentEnv;
  try {
    platform = await resolvePlatformDeploymentEnv(options);
  } catch (error) {
    return {
      status: "platform-failed",
      error: errorMessage(error),
      keys: error instanceof PlatformSettingError ? error.keys : [],
    };
  }
  return {
    status: "compared",
    diff: compareEnvironments(legacy.env, platform.env),
    keyCount: legacy.keys.length,
  };
}
