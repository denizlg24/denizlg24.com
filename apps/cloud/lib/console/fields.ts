import { deployBuilderSchema, deployRuntimeSchema } from "@repo/schemas/cloud";
import {
  domainProperties,
  putVaultRequestSchema,
  type ResourceType,
  secretProperties,
  siteProperties,
  slotProperties,
  vaultProperties,
} from "@repo/schemas/platform";
import { z } from "zod";

export type FieldInput =
  | { kind: "text"; nullable: boolean }
  | { kind: "number"; nullable: boolean }
  | { kind: "boolean" }
  | { kind: "enum"; options: readonly string[]; nullable: boolean }
  | { kind: "date"; nullable: boolean };

export interface FieldSpec {
  /** Path inside `properties`: `["repository", "productionBranch"]`. */
  path: readonly string[];
  input: FieldInput;
  /** The API's schema for the value, for validation as you type. */
  schema: z.ZodType;
}

const text = (nullable = false): FieldInput => ({ kind: "text", nullable });
const number = (nullable = false): FieldInput => ({ kind: "number", nullable });
const boolean: FieldInput = { kind: "boolean" };

const site = siteProperties.shape;
const repository = site.repository.shape;
const vaultInput = putVaultRequestSchema.shape.properties.unwrap().shape;

/**
 * The properties a write may change, by type. Everything else is immutable
 * after creation or set by the platform (the providers refuse it), so it is
 * shown read-only rather than offered and then rejected.
 */
const FIELDS: Partial<Record<ResourceType, readonly FieldSpec[]>> = {
  "Deniz.Web/sites": [
    { path: ["repository", "owner"], input: text(), schema: repository.owner },
    { path: ["repository", "name"], input: text(), schema: repository.name },
    {
      path: ["repository", "productionBranch"],
      input: text(),
      schema: repository.productionBranch,
    },
    { path: ["rootDirectory"], input: text(true), schema: site.rootDirectory },
    { path: ["framework"], input: text(true), schema: site.framework },
    {
      path: ["builder"],
      input: {
        kind: "enum",
        options: deployBuilderSchema.options,
        nullable: false,
      },
      schema: site.builder,
    },
    {
      path: ["runtime"],
      input: {
        kind: "enum",
        options: deployRuntimeSchema.options,
        nullable: true,
      },
      schema: site.runtime,
    },
    {
      path: ["runtimeVersion"],
      input: text(true),
      schema: site.runtimeVersion,
    },
    {
      path: ["installCommand"],
      input: text(true),
      schema: site.installCommand,
    },
    { path: ["buildCommand"], input: text(true), schema: site.buildCommand },
    { path: ["startCommand"], input: text(true), schema: site.startCommand },
    {
      path: ["dockerfilePath"],
      input: text(true),
      schema: site.dockerfilePath,
    },
    { path: ["healthPath"], input: text(), schema: site.healthPath },
    {
      path: ["healthTimeoutMs"],
      input: number(),
      schema: site.healthTimeoutMs,
    },
    {
      path: ["memoryReservationMb"],
      input: number(),
      schema: site.memoryReservationMb,
    },
    {
      path: ["memoryLimitMb"],
      input: number(true),
      schema: site.memoryLimitMb,
    },
    { path: ["cpuLimit"], input: number(), schema: site.cpuLimit },
    { path: ["autoDeploy"], input: boolean, schema: site.autoDeploy },
    { path: ["previewDeploys"], input: boolean, schema: site.previewDeploys },
  ],
  "Deniz.Web/sites/domains": [
    {
      path: ["isPrimary"],
      input: boolean,
      schema: domainProperties.shape.isPrimary,
    },
    {
      path: ["redirectTo"],
      input: text(true),
      schema: domainProperties.shape.redirectTo,
    },
  ],
  "Deniz.Web/sites/slots": [
    {
      path: ["gitRef"],
      input: text(true),
      schema: slotProperties.shape.gitRef,
    },
  ],
  "Deniz.KeyVault/vaults": [
    {
      path: ["softDeleteRetentionDays"],
      input: number(),
      schema: vaultInput.softDeleteRetentionDays.unwrap(),
    },
    {
      path: ["purgeProtection"],
      input: boolean,
      schema: vaultProperties.shape.purgeProtection,
    },
  ],
  "Deniz.KeyVault/vaults/secrets": [
    {
      path: ["enabled"],
      input: boolean,
      schema: secretProperties.shape.enabled,
    },
    {
      path: ["expiresAt"],
      input: { kind: "date", nullable: true },
      schema: secretProperties.shape.expiresAt,
    },
    {
      path: ["notBefore"],
      input: { kind: "date", nullable: true },
      schema: secretProperties.shape.notBefore,
    },
    {
      path: ["contentType"],
      input: text(true),
      schema: z.string().min(1).max(255).nullable(),
    },
  ],
};

export function editableFields(type: ResourceType): readonly FieldSpec[] {
  return FIELDS[type] ?? [];
}

export function fieldKey(path: readonly string[]): string {
  return path.join(".");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function valueAtPath(
  properties: Readonly<Record<string, unknown>>,
  path: readonly string[],
): unknown {
  let current: unknown = properties;
  for (const segment of path) {
    if (!isRecord(current)) return undefined;
    current = current[segment];
  }
  return current;
}

/**
 * The `properties` of a PATCH that sets one field. PATCH merges only the top
 * level, so a nested field sends its whole parent object with the one value
 * replaced.
 */
export function patchAtPath(
  properties: Readonly<Record<string, unknown>>,
  path: readonly string[],
  value: unknown,
): Record<string, unknown> {
  const [head, ...rest] = path;
  if (head === undefined) return {};
  if (rest.length === 0) return { [head]: value };
  const inner = properties[head];
  return {
    [head]: {
      ...(isRecord(inner) ? inner : {}),
      ...patchAtPath(isRecord(inner) ? inner : {}, rest, value),
    },
  };
}

/** How a field reads in a text box: null is empty. */
export function draftText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

export type DraftResult =
  | { ok: true; value: unknown }
  | { ok: false; message: string };

/**
 * A typed draft to the value it would write, checked with the field's API
 * schema. Empty text is null for nullable fields.
 */
export function parseDraft(field: FieldSpec, draft: string): DraftResult {
  const { input } = field;
  let value: unknown = draft;
  if (draft.trim() === "" && "nullable" in input && input.nullable) {
    value = null;
  } else if (input.kind === "number") {
    if (draft.trim() === "") return { ok: false, message: "Required" };
    const parsed = Number(draft);
    if (!Number.isFinite(parsed)) return { ok: false, message: "A number" };
    value = parsed;
  } else if (input.kind === "boolean") {
    value = draft === "true";
  }
  const result = field.schema.safeParse(value);
  if (!result.success) {
    return { ok: false, message: result.error.issues[0]?.message ?? "Invalid" };
  }
  return { ok: true, value };
}
