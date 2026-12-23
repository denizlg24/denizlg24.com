import { z } from "zod";

export const invocationSchema = z.object({
  /** The name it was started under. */
  as: z.string(),
  args: z.array(z.string()),
  isInit: z.boolean(),
  cwd: z.string(),
  env: z.record(z.string(), z.string()),
  /** The module directory's files as they were when tofu started. */
  files: z.record(z.string(), z.string()),
});
export type Invocation = z.infer<typeof invocationSchema>;

export const fakeTofuConfigSchema = z.object({
  initExit: z.number().optional(),
  exit: z.number().optional(),
  /** Which run waits for `release()` or a signal before it exits. */
  hold: z.enum(["init", "command"]).optional(),
  signalExit: z.number().optional(),
  /** Releases the state lock through the proxy after a signal. */
  unlockOnSignal: z.boolean().optional(),
});
export type FakeTofuConfig = z.infer<typeof fakeTofuConfigSchema>;
