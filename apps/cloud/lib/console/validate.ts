import type { z } from "zod";

/** The first issue's message, or null when the value parses. For live field validation. */
export function zodMessage(schema: z.ZodType, value: unknown): string | null {
  const result = schema.safeParse(value);
  return result.success ? null : (result.error.issues[0]?.message ?? "Invalid");
}
