import type {
  ParsedResourceId,
  ResourceProvider as ProviderNamespace,
  ResourceType,
} from "@repo/schemas/platform";

import { ValidationError } from "../../errors";
import { stableJson } from "../backfill-diff";
import type { PlatformProvider, ProviderCurrent } from "../provider";

export function nameOf(id: ParsedResourceId): string {
  return id.names[0] ?? "";
}

export function lastNameOf(id: ParsedResourceId): string {
  return id.names.at(-1) ?? "";
}

/** A Failed row that never provisioned anything is retried as a create. */
export function isCreate(current: ProviderCurrent | null): boolean {
  return (
    current === null ||
    (current.provisioningState === "Failed" && current.backing === null)
  );
}

/** Keys of `provided` whose value differs from the same key of `current`. */
export function changedKeys(
  provided: Record<string, unknown>,
  current: Record<string, unknown>,
): string[] {
  return Object.keys(provided).filter(
    (key) => stableJson(provided[key]) !== stableJson(current[key]),
  );
}

interface Parser<T> {
  safeParse(input: unknown):
    | { success: true; data: T }
    | {
        success: false;
        error: { issues: readonly { path: PropertyKey[]; message: string }[] };
      };
}

export function parseProperties<T>(schema: Parser<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new ValidationError(
      parsed.error.issues
        .map(
          (issue) =>
            `${issue.path.map(String).join(".") || "properties"}: ${issue.message}`,
        )
        .join("; "),
      "INVALID_PROPERTIES",
    );
  }
  return parsed.data;
}

export function rejectUnknownKeys(
  provided: Record<string, unknown>,
  known: readonly string[],
): void {
  const unknown = Object.keys(provided).filter((key) => !known.includes(key));
  if (unknown.length > 0) {
    throw new ValidationError(
      `${unknown.join(", ")} are not properties of this resource`,
      "UNKNOWN_PROPERTY",
    );
  }
}

export function writeNotSupported(type: ResourceType, why: string): never {
  throw new ValidationError(
    `${type} cannot be written through the platform API: ${why}`,
    "WRITE_NOT_SUPPORTED",
  );
}

export type TypeHandler = Omit<PlatformProvider, "namespace" | "types">;

/**
 * One provider for a namespace whose types differ in what they can do: each
 * writable type has its own handler, and a read-only type refuses every verb
 * at validation, before anything is planned or applied.
 */
export function dispatchProvider(
  namespace: ProviderNamespace,
  handlers: Partial<Record<ResourceType, TypeHandler>>,
  readOnly: Partial<Record<ResourceType, string>>,
): PlatformProvider {
  const handlerFor = (type: ResourceType): TypeHandler => {
    const handler = handlers[type];
    if (!handler) throw new Error(`${type} has no write handler`);
    return handler;
  };
  const writable = Object.keys(handlers).filter(isKeyOf(handlers));
  const refused = Object.keys(readOnly).filter(isKeyOf(readOnly));
  return {
    namespace,
    types: [...writable, ...refused],
    validate(request) {
      const why = readOnly[request.id.type];
      if (why !== undefined) return writeNotSupported(request.id.type, why);
      return handlerFor(request.id.type).validate(request);
    },
    plan: (executor, request, desired) =>
      handlerFor(request.id.type).plan(executor, request, desired),
    apply: (context, step) => handlerFor(step.id.type).apply(context, step),
    readBack: (context, step) =>
      handlerFor(step.id.type).readBack(context, step),
  };
}

function isKeyOf<T extends object>(
  record: T,
): (key: string) => key is Extract<keyof T, ResourceType> {
  return (key): key is Extract<keyof T, ResourceType> => key in record;
}
