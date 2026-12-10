import { forgeHealthConfigFromEnv } from "./config";
import { createHostReader } from "./host";
import { createProbes } from "./probes";
import { createHealthApp } from "./routes";
import { HealthSampler } from "./sampler";

const VERSION = process.env.APP_VERSION ?? "dev";

if (process.argv.includes("--version")) {
  console.log(VERSION);
  process.exit(0);
}

const config = forgeHealthConfigFromEnv();

const sampler = new HealthSampler({
  probes: createProbes(config),
  readHost: createHostReader(),
  sampleIntervalMs: config.sampleIntervalMs,
});
sampler.start();

const server = Bun.serve({
  fetch: createHealthApp(() => sampler.snapshot()).fetch,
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
  }),
);

function shutdown(): void {
  sampler.stop();
  void server.stop().then(() => process.exit(0));
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
