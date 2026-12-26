import { parentPort, Worker, workerData } from "node:worker_threads";
import { z } from "zod";
import { runSandbox, type SandboxOutcome, sandboxLimits } from "../ai/sandbox";

const taskSchema = z.object({ code: z.string(), dataJson: z.string() });
const outcomeSchema = z.union([
  z.object({ ok: z.literal(true), json: z.string() }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);

/** The interrupt handler stops a script; this catches a thread that is stuck. */
const GRACE_MS = 20_000;

/**
 * Runs each script on its own thread, `size` at a time. A script is
 * synchronous for up to its whole deadline, which on the main thread would
 * stop job heartbeats and /healthz.
 */
export function sandboxPool(script: URL, size: number) {
  let active = 0;
  const waiting: (() => void)[] = [];

  const runThread = (code: string, dataJson: string) =>
    new Promise<SandboxOutcome>((resolve) => {
      const thread = new Worker(script, { workerData: { code, dataJson } });
      const finish = (outcome: SandboxOutcome) => {
        clearTimeout(limit);
        resolve(outcome);
        void thread.terminate();
      };
      const limit = setTimeout(
        () => finish({ ok: false, error: "The script did not stop in time." }),
        sandboxLimits.deadlineMs + GRACE_MS,
      );
      thread.once("message", (message: unknown) => {
        const parsed = outcomeSchema.safeParse(message);
        finish(
          parsed.success
            ? parsed.data
            : { ok: false, error: "The script returned nothing readable." },
        );
      });
      thread.once("error", (error) =>
        finish({
          ok: false,
          error: error instanceof Error ? error.message : "The script failed.",
        }),
      );
      thread.once("exit", () =>
        finish({ ok: false, error: "The script's thread stopped." }),
      );
    });

  return async (code: string, dataJson: string): Promise<SandboxOutcome> => {
    if (active >= size)
      await new Promise<void>((resolve) => waiting.push(resolve));
    else active++;
    try {
      return await runThread(code, dataJson);
    } finally {
      // A waiter inherits the slot, so `active` only falls when none is left.
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

/** The thread's side: one script, one answer. */
export async function serveSandbox() {
  const { code, dataJson } = taskSchema.parse(workerData);
  parentPort?.postMessage(await runSandbox(code, dataJson));
}
