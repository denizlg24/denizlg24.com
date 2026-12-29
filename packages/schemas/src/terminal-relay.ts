import { z } from "zod";

export const terminalInputEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("input"),
    data: z.string().min(1).max(16_000),
  }),
  z.object({
    kind: z.literal("resize"),
    cols: z.number().int().min(2).max(500),
    rows: z.number().int().min(2).max(200),
  }),
]);
export type TerminalInputEvent = z.infer<typeof terminalInputEventSchema>;

/** One long-poll read of a relayed terminal: agent-canvas's read page. */
export const codingRunTerminalPageSchema = z.object({
  cursor: z.number().int().nonnegative(),
  /** `after` lay before the oldest output kept; `data` restarts there. */
  truncated: z.boolean(),
  data: z.string(),
  /** Input is accepted. */
  live: z.boolean(),
});
export type CodingRunTerminalPage = z.infer<typeof codingRunTerminalPageSchema>;
