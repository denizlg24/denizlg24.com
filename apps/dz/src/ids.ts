import {
  formatResourceId,
  type ParsedResourceId,
  parseResourceId,
  type ResourceType,
} from "@repo/schemas/platform";
import type { Ctx } from "./command";
import { UsageError } from "./errors";

/**
 * A full id, or `Provider/type/name[/childType/childName]` completed with the
 * group, so `Deniz.Data/postgresDatabases/shortn-db -g shortn-prod` works.
 */
export function resolveResourceId(
  input: string,
  group: string | undefined,
): ParsedResourceId {
  const full = input.startsWith("/")
    ? input
    : group
      ? `/resourceGroups/${group}/providers/${input}`
      : null;
  if (full === null) {
    throw new UsageError(
      `"${input}" is not a full resource id; pass -g <group> to use the short form`,
    );
  }
  const parsed = parseResourceId(full);
  if (!parsed) throw new UsageError(`Not a resource id: ${input}`);
  return parsed;
}

export function resourceArg(ctx: Ctx, index = 0): ParsedResourceId {
  return resolveResourceId(
    ctx.positional(index, "resource id"),
    ctx.str("group") ?? ctx.settings.group ?? undefined,
  );
}

export function idFor(
  group: string,
  type: ResourceType,
  ...names: string[]
): string {
  return formatResourceId({ group, type, names });
}

export function lastName(id: ParsedResourceId): string {
  return id.names.at(-1) ?? "";
}
