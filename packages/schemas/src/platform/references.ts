import { z } from "zod";

import { resourceConnectionScopeSchema } from "../cloud/resources";
import { platformDateTimeSchema, resourceNameSchema } from "./common";
import { resourceIdSchema } from "./resource-id";

/** The fixed surface every data resource exposes to `@resource(...)`. */
export const RESOURCE_REFERENCE_PROPERTIES = [
  "connectionString",
  "host",
  "port",
  "database",
  "username",
  "password",
  "keyPrefix",
] as const;
export const resourceReferencePropertySchema = z.enum(
  RESOURCE_REFERENCE_PROPERTIES,
);
export type ResourceReferenceProperty = z.infer<
  typeof resourceReferencePropertySchema
>;

const VAULT_NAME = "[a-z][a-z0-9-]{1,62}";
const SECRET_NAME = "[a-z0-9][a-z0-9-]{0,126}";
const PROPERTY = RESOURCE_REFERENCE_PROPERTIES.join("|");

const VAULT_REFERENCE = new RegExp(
  `^@vault\\((${VAULT_NAME})/(${SECRET_NAME})\\)$`,
);
const RESOURCE_REFERENCE = new RegExp(
  `^@resource\\((${VAULT_NAME})\\)\\.(${PROPERTY})$`,
);
const TEMPLATE_TOKEN = new RegExp(
  `\\$\\{@resource\\((${VAULT_NAME})\\)\\.(${PROPERTY})\\}`,
  "g",
);

export const secretNameSchema = z
  .string()
  .regex(new RegExp(`^${SECRET_NAME}$`), `Expected ^${SECRET_NAME}$`);

export const settingValueSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("plain"), value: z.string() }),
  z.object({
    kind: z.literal("vault"),
    vault: resourceNameSchema,
    secret: secretNameSchema,
  }),
  z.object({
    kind: z.literal("resource"),
    resource: resourceNameSchema,
    property: resourceReferencePropertySchema,
  }),
  z.object({ kind: z.literal("template"), template: z.string() }),
]);
export type SettingValue = z.infer<typeof settingValueSchema>;

export type SettingReference = Exclude<
  SettingValue,
  { kind: "plain" } | { kind: "template" }
>;

function isReferenceProperty(
  value: string,
): value is ResourceReferenceProperty {
  return resourceReferencePropertySchema.safeParse(value).success;
}

/**
 * `@vault(group-kv/name)`, `@resource(db).connectionString` and
 * `${@resource(db).host}:${@resource(db).port}` templates; anything else is a
 * plain value, including text that merely resembles a reference.
 */
export function parseSettingValue(raw: string): SettingValue {
  const vault = VAULT_REFERENCE.exec(raw);
  if (vault?.[1] !== undefined && vault[2] !== undefined) {
    return { kind: "vault", vault: vault[1], secret: vault[2] };
  }
  const resource = RESOURCE_REFERENCE.exec(raw);
  if (
    resource?.[1] !== undefined &&
    resource[2] !== undefined &&
    isReferenceProperty(resource[2])
  ) {
    return { kind: "resource", resource: resource[1], property: resource[2] };
  }
  if (new RegExp(TEMPLATE_TOKEN.source).test(raw)) {
    return { kind: "template", template: raw };
  }
  return { kind: "plain", value: raw };
}

export function formatSettingValue(value: SettingValue): string {
  switch (value.kind) {
    case "plain":
      return value.value;
    case "vault":
      return `@vault(${value.vault}/${value.secret})`;
    case "resource":
      return `@resource(${value.resource}).${value.property}`;
    case "template":
      return value.template;
  }
}

/** Every vault secret and data resource a value reads, templates included. */
export function settingReferences(value: SettingValue): SettingReference[] {
  if (value.kind === "vault" || value.kind === "resource") return [value];
  if (value.kind === "plain") return [];
  const found: SettingReference[] = [];
  for (const match of value.template.matchAll(TEMPLATE_TOKEN)) {
    const [, resource, property] = match;
    if (
      resource !== undefined &&
      property !== undefined &&
      isReferenceProperty(property)
    ) {
      found.push({ kind: "resource", resource, property });
    }
  }
  return found;
}

export const REFERENCE_KINDS = ["connection", "setting"] as const;
export const referenceKindSchema = z.enum(REFERENCE_KINDS);
export type ReferenceKind = z.infer<typeof referenceKindSchema>;

/** One edge of "what uses this": `from` consumes `to`. */
export const resourceReferenceSchema = z.object({
  id: z.uuid(),
  from: resourceIdSchema,
  to: resourceIdSchema,
  kind: referenceKindSchema,
  envPrefix: z.string(),
  scope: resourceConnectionScopeSchema,
  crossGroup: z.boolean(),
  createdAt: platformDateTimeSchema,
});
export type ResourceReference = z.infer<typeof resourceReferenceSchema>;

export const REFERENCE_DIRECTIONS = ["inbound", "outbound", "both"] as const;
export const referenceQuerySchema = z.object({
  direction: z.enum(REFERENCE_DIRECTIONS).default("inbound"),
});
export type ReferenceQuery = z.infer<typeof referenceQuerySchema>;
