import { z } from "zod";

export const EXEC_DEFAULT_COLS = 80;
export const EXEC_DEFAULT_ROWS = 24;

export const execColsSchema = z.number().int().min(20).max(500);
export const execRowsSchema = z.number().int().min(5).max(200);

export const execCommandSchema = z
  .array(z.string().min(1).max(1_024))
  .min(1)
  .max(32);

/** The Docker ids the agent accepts; names are never trusted from a caller. */
export const execContainerIdSchema = z.string().regex(/^[0-9a-f]{12,64}$/);

/**
 * Query of the agent's exec upgrade, `GET /containers/:id/exec`. `command`
 * repeats once per argument; absent means "a shell", bash then sh.
 */
export const agentExecQuerySchema = z.object({
  deployment: z.uuid().optional(),
  command: execCommandSchema.optional(),
  cols: z.coerce.number().pipe(execColsSchema).optional(),
  rows: z.coerce.number().pipe(execRowsSchema).optional(),
});
export type AgentExecQuery = z.infer<typeof agentExecQuerySchema>;

/**
 * Binary frames are raw terminal bytes in both directions. Text frames are
 * these JSON control frames, tagged `t` like the host terminal's.
 */
export const execClientFrameSchema = z.discriminatedUnion("t", [
  z.object({
    t: z.literal("resize"),
    cols: execColsSchema,
    rows: execRowsSchema,
  }),
  z.object({ t: z.literal("ping") }),
  z.object({ t: z.literal("pong") }),
]);
export type ExecClientFrame = z.infer<typeof execClientFrameSchema>;

export const execServerFrameSchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("ready"), command: z.array(z.string()) }),
  z.object({ t: z.literal("exit"), code: z.number().int().nullable() }),
  z.object({ t: z.literal("error"), message: z.string() }),
  z.object({ t: z.literal("ping") }),
  z.object({ t: z.literal("pong") }),
]);
export type ExecServerFrame = z.infer<typeof execServerFrameSchema>;

/** WebSocket close codes, in the application range, shared by agent, API and browser. */
export const EXEC_CLOSE = {
  notFound: 4404,
  forbidden: 4403,
  busy: 4429,
  idle: 4408,
  lifetime: 4409,
  backpressure: 4413,
} as const;
