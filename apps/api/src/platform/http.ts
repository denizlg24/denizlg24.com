import { ValidationError } from "@repo/cloud-core";
import type { WriteOptions } from "@repo/cloud-core/platform";
import {
  DEFAULT_PLATFORM_CALLER,
  type ParsedResourceId,
  PLATFORM_CALLER_HEADER,
  type PlatformCaller,
  parseResourceId,
  platformCallerSchema,
} from "@repo/schemas/platform";
import type { Context } from "hono";
import type { z } from "zod";

export function parsedIdOrThrow(path: string): ParsedResourceId {
  const parsed = parseResourceId(path);
  if (!parsed) {
    throw new ValidationError(
      `Not a resource path: ${path}`,
      "INVALID_RESOURCE_ID",
    );
  }
  return parsed;
}

// A path segment that fails its schema is a malformed id, not generic bad
// input: clients key on INVALID_RESOURCE_ID for both.
export function resourcePathParams<T extends z.ZodType>(
  schema: T,
  params: Record<string, string>,
): z.output<T> {
  const parsed = schema.safeParse(params);
  if (!parsed.success) {
    throw new ValidationError("Not a resource path", "INVALID_RESOURCE_ID");
  }
  return parsed.data;
}

export async function jsonBody(
  context: Context,
  allowEmpty = false,
): Promise<unknown> {
  const text = await context.req.text();
  if (text.trim() === "") {
    if (allowEmpty) return {};
    throw new ValidationError("A JSON body is required", "INVALID_BODY");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ValidationError("The body is not valid JSON", "INVALID_BODY");
  }
}

export interface RequestWriteOptions extends WriteOptions {
  caller: PlatformCaller;
  ifNoneMatch: string | undefined;
}

export function writeOptions(context: Context): RequestWriteOptions {
  const header = context.req.header(PLATFORM_CALLER_HEADER);
  const caller = platformCallerSchema.safeParse(
    header ?? DEFAULT_PLATFORM_CALLER,
  );
  if (!caller.success) {
    throw new ValidationError(
      `${PLATFORM_CALLER_HEADER} is not a known caller`,
      "INVALID_CALLER",
    );
  }
  const pinned = context.get("pinnedWrite");
  return {
    caller: caller.data,
    ifMatch: pinned?.ifMatch ?? context.req.header("if-match"),
    ifNoneMatch: pinned?.ifNoneMatch ?? context.req.header("if-none-match"),
  };
}
