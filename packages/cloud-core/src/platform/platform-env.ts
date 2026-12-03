import { createHash } from "node:crypto";

import type { SettingValue } from "@repo/schemas/platform";

import {
  type ResolveDeploymentEnvOptions,
  type ResolvedDeploymentEnv,
  resolveDeploymentEnv,
} from "../deploy/env";
import { ValidationError } from "../errors";

export type SecretReader = (vault: string, secret: string) => Promise<string>;

export interface ResolvePlatformEnvOptions extends ResolveDeploymentEnvOptions {
  /** The site's settings, key to value. Empty means nothing is overlaid. */
  settings: Readonly<Record<string, SettingValue>>;
  readSecret: SecretReader;
}

export class PlatformSettingError extends ValidationError {
  readonly keys: readonly string[];

  constructor(message: string, code: string, keys: readonly string[]) {
    super(message, code);
    this.keys = keys;
  }
}

/**
 * Plain and `@vault(...)` settings only. `@resource(...)` references and
 * templates resolve in the write phase; a setting of that kind refuses the
 * deploy rather than being skipped, because skipping would hand the container
 * a missing variable.
 */
async function resolveSettings(
  settings: Readonly<Record<string, SettingValue>>,
  readSecret: SecretReader,
): Promise<Map<string, string>> {
  const resolved = new Map<string, string>();
  const unsupported: string[] = [];
  const unreadable: string[] = [];
  for (const [key, setting] of Object.entries(settings).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (setting.kind === "plain") {
      resolved.set(key, setting.value);
    } else if (setting.kind === "vault") {
      try {
        resolved.set(key, await readSecret(setting.vault, setting.secret));
      } catch {
        unreadable.push(key);
      }
    } else {
      unsupported.push(key);
    }
  }
  if (unsupported.length > 0) {
    throw new PlatformSettingError(
      `Settings of kind resource or template are not resolvable yet: ${unsupported.join(", ")}`,
      "PLATFORM_SETTING_UNSUPPORTED",
      unsupported,
    );
  }
  if (unreadable.length > 0) {
    throw new PlatformSettingError(
      `Vault secrets could not be read for: ${unreadable.join(", ")}`,
      "PLATFORM_SETTING_UNREADABLE",
      unreadable,
    );
  }
  return resolved;
}

/**
 * The legacy resolver with the site's settings laid over it. A setting wins
 * over a legacy row of the same key whatever the row's source, and a literal
 * the settings replace is never decrypted. Bindings, templates and the
 * deployment and project namespaces still come from the legacy rows.
 */
export async function resolvePlatformDeploymentEnv(
  options: ResolvePlatformEnvOptions,
): Promise<ResolvedDeploymentEnv> {
  const overlay = await resolveSettings(options.settings, options.readSecret);
  const legacy = await resolveDeploymentEnv({
    ...options,
    decrypt: (row) => (overlay.has(row.key) ? "" : options.decrypt(row)),
  });
  const env = { ...legacy.env, ...Object.fromEntries(overlay) };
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
