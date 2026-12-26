import { isMainThread } from "node:worker_threads";
import { setSandboxRunner } from "@/lib/ai/compute-tools";
import { sandboxPool, serveSandbox } from "@/lib/jobs/sandbox-thread";
import { startWorker } from "@/lib/jobs/worker";

const positive = (value: string | undefined, fallback: number) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

// The bundle is one file, so it is also the script its own threads run.
if (isMainThread) {
  setSandboxRunner(sandboxPool(new URL(import.meta.url), 2));
  await startWorker({
    concurrency: positive(process.env.WORKER_CONCURRENCY, 4),
    port: positive(process.env.PORT, 3000),
  });
} else {
  await serveSandbox();
}
