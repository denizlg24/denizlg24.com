import { z } from "zod";
import { createGateway } from "./gateway";
import { logError } from "./log";

const optional = z
  .string()
  .optional()
  .transform((value) => value || undefined);

const env = z
  .object({
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    LLMS_INTERNAL_TOKEN: z.string().min(16),
    LLMS_METRICS_TOKEN: optional,
    LLMS_CONSOLE_URL: z.url({ protocol: /^https?$/ }),
    LLMS_GPU_METRICS_URL: z
      .union([z.literal(""), z.url({ protocol: /^https?$/ })])
      .optional()
      .transform((value) => value || undefined),
    FORGE_GIT_SHA: optional,
    PORT: z.coerce.number().int().positive().default(3000),
  })
  .parse(process.env);

// Forge stops a container 10 s after asking it to.
const STOP_DEADLINE_MS = 7500;
const FLUSH_MS = 200;

const gateway = await createGateway({
  databaseUrl: env.DATABASE_URL,
  internalToken: env.LLMS_INTERNAL_TOKEN,
  metricsToken: env.LLMS_METRICS_TOKEN,
  consoleUrl: env.LLMS_CONSOLE_URL,
  version: env.FORGE_GIT_SHA ?? "dev",
  gpuMetricsUrl: env.LLMS_GPU_METRICS_URL,
  upstreamKeys: Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name.endsWith("_API_KEY")),
  ),
});

const server = Bun.serve({
  port: env.PORT,
  idleTimeout: 0,
  // Above the gateway's own 8 MB, so that it answers the refusal.
  maxRequestBodySize: 16 * 1024 * 1024,
  fetch: (request, server) =>
    gateway.fetch(request, {
      ip: server.requestIP(request)?.address ?? null,
    }),
});
console.log(`[llm-gateway] listening on ${server.port}`);

let exiting = false;
async function shutDown(): Promise<void> {
  if (exiting) return;
  exiting = true;
  void server.stop();
  await Promise.race([
    gateway.stop().catch((error) => logError("shutdown", error)),
    Bun.sleep(STOP_DEADLINE_MS),
  ]);
  // Lets the closing events of open streams reach their sockets.
  await Bun.sleep(FLUSH_MS);
  void server.stop(true);
  process.exit(0);
}

process.on("SIGTERM", () => void shutDown());
process.on("SIGINT", () => void shutDown());
