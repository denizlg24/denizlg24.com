import { buildGroups, secretReader } from "./build-groups";
import { checksConfigFromEnv } from "./checks-config";
import { forgeHealthConfigFromEnv } from "./config";
import { createCredentialReader } from "./credentials";
import { createHeartbeat } from "./heartbeat";
import { createHostReader } from "./host";
import { buildSnapshot } from "./monitor";
import { createProbes } from "./probes";
import { createHealthApp } from "./routes";
import { HealthSampler } from "./sampler";
import { isUnderPressure } from "./verdict";

const VERSION = process.env.APP_VERSION ?? "dev";

if (process.argv.includes("--version")) {
  console.log(VERSION);
  process.exit(0);
}

function logError(message: string, error: unknown): void {
  console.error(
    JSON.stringify({
      level: "error",
      message,
      error: error instanceof Error ? error.message : String(error),
    }),
  );
}

const config = forgeHealthConfigFromEnv();
const checksConfig = checksConfigFromEnv();
const readCredential = createCredentialReader(
  checksConfig.credentialsDirectory,
);

const sampler = new HealthSampler({
  probes: createProbes(config),
  readHost: createHostReader(),
  sampleIntervalMs: config.sampleIntervalMs,
  onSampled: checksConfig.heartbeatUrl
    ? createHeartbeat(checksConfig.heartbeatUrl, fetch, (error) =>
        logError("heartbeat failed", error),
      )
    : undefined,
});

const { groups, close } = buildGroups({
  config: checksConfig,
  readCredential,
  underPressure: () => isUnderPressure(sampler.snapshot().pressure),
  onError: (error) => logError("check group failed", error),
});

sampler.start();
for (const group of groups) group.start();

const readToken = checksConfig.readToken
  ? secretReader(checksConfig.readToken, readCredential)
  : undefined;

const server = Bun.serve({
  fetch: createHealthApp(() => sampler.snapshot(), {
    readFullSnapshot: () => buildSnapshot({ sampler, groups }),
    readToken,
  }).fetch,
  hostname: config.host,
  port: config.port,
});

console.log(
  JSON.stringify({
    level: "info",
    message: "forge-health listening",
    version: VERSION,
    host: config.host,
    port: config.port,
    groups: groups.map((group) => group.area),
  }),
);

function shutdown(): void {
  sampler.stop();
  for (const group of groups) group.stop();
  void Promise.all([server.stop(), close()]).then(() => process.exit(0));
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
