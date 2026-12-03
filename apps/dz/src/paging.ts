import { LIST_LIMIT_MAX, listResponseSchema } from "@repo/schemas/platform";
import type { z } from "zod";
import type { ApiClient } from "./client";

export async function listAll<S extends z.ZodType>(
  api: ApiClient,
  item: S,
  path: string,
  query: Record<string, string | number | boolean | undefined> = {},
  max = Number.POSITIVE_INFINITY,
): Promise<z.output<S>[]> {
  const schema = listResponseSchema(item);
  const collected: z.output<S>[] = [];
  let cursor: string | undefined;
  do {
    const { data } = await api.json(schema, "GET", path, {
      query: { ...query, limit: LIST_LIMIT_MAX, cursor },
    });
    collected.push(...data.value);
    cursor = data.nextCursor ?? undefined;
  } while (cursor !== undefined && collected.length < max);
  return collected.slice(0, max);
}
