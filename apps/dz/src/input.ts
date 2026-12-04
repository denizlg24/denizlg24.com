import type { Tags } from "@repo/schemas/platform";
import { tagsSchema } from "@repo/schemas/platform";
import { z } from "zod";
import type { Ctx, OptionSpecs } from "./command";
import { UsageError } from "./errors";
import { readStdin } from "./prompt";

export const BODY_OPTIONS: OptionSpecs = {
  file: {
    type: "string",
    short: "f",
    description: "JSON or YAML body ({tags?, properties?}); - reads stdin",
  },
  set: {
    type: "string",
    multiple: true,
    description: "property key=value (JSON when it parses, else a string)",
  },
  tag: { type: "string", multiple: true, description: "tag key=value" },
};

export function parseDocument(text: string, label: string): unknown {
  try {
    return label.endsWith(".json") ? JSON.parse(text) : Bun.YAML.parse(text);
  } catch (error) {
    throw new UsageError(
      `${label}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export async function readDocument(path: string): Promise<unknown> {
  if (path === "-") return parseDocument(await readStdin(), "stdin");
  const file = Bun.file(path);
  if (!(await file.exists())) throw new UsageError(`No such file: ${path}`);
  return parseDocument(await file.text(), path);
}

function splitPair(raw: string, flag: string): [string, string] {
  const index = raw.indexOf("=");
  if (index < 1)
    throw new UsageError(`--${flag} expects key=value, got "${raw}"`);
  return [raw.slice(0, index), raw.slice(index + 1)];
}

export function parseTags(pairs: string[]): Tags | undefined {
  if (pairs.length === 0) return undefined;
  const tags: Record<string, string> = {};
  for (const pair of pairs) {
    const [key, value] = splitPair(pair, "tag");
    tags[key] = value;
  }
  const parsed = tagsSchema.safeParse(tags);
  if (!parsed.success) throw new UsageError(parsed.error.message);
  return parsed.data;
}

function parseScalar(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

const bodySchema = z.object({
  tags: tagsSchema.optional(),
  properties: z.record(z.string(), z.unknown()).optional(),
});
export type ResourceBody = z.infer<typeof bodySchema>;

/** File body first, then `--set` and `--tag` layered over it. */
export async function resourceBody(ctx: Ctx): Promise<ResourceBody> {
  const path = ctx.str("file");
  const fromFile = path === undefined ? {} : await readDocument(path);
  const parsed = bodySchema.safeParse(fromFile);
  if (!parsed.success) throw new UsageError(parsed.error.message);

  const properties = { ...parsed.data.properties };
  for (const pair of ctx.list("set")) {
    const [key, value] = splitPair(pair, "set");
    properties[key] = parseScalar(value);
  }
  const tags = parseTags(ctx.list("tag")) ?? parsed.data.tags;
  const body: ResourceBody = {};
  if (Object.keys(properties).length > 0) body.properties = properties;
  if (tags) body.tags = tags;
  return body;
}
