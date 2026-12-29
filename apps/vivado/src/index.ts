import { chmod, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { createApp, createShellApp, type Services } from "./app";
import { configFromEnv, pathsFor } from "./config";
import { Containers } from "./containers";
import { exec } from "./exec";
import { Git } from "./git";
import { installedVersion } from "./installation";
import { Jobs } from "./jobs";
import { createNotifier } from "./notify";
import { Workstation } from "./overview";
import { Parts } from "./parts";
import { Projects } from "./projects";
import { Queue } from "./queue";
import { JobStore } from "./store";
import { Terminals } from "./terminals";

const VERSION = process.env.APP_VERSION ?? "dev";

if (process.argv.includes("--version")) {
  console.log(VERSION);
  process.exit(0);
}

function log(message: string, error: unknown): void {
  console.error(
    JSON.stringify({
      level: "error",
      message,
      error: error instanceof Error ? error.message : String(error),
    }),
  );
}

const config = configFromEnv();
const paths = pathsFor(config);
await mkdir(paths.meta, { recursive: true, mode: 0o700 });
for (const path of Object.values(paths)) {
  await mkdir(path, { recursive: true, mode: 0o700 });
}

const store = new JobStore(paths.jobs, log);
await store.refresh();
const containers = new Containers(config, paths, exec);
const git = new Git(containers, exec);
const projects = new Projects({
  root: paths.projects,
  metaRoot: join(paths.meta, "projects"),
  git,
  jobs: store,
  containers,
  log,
});
const notify = config.notify ? createNotifier(config.notify, log) : null;
const queue: Queue = new Queue({
  store,
  containers,
  statePath: join(paths.meta, "queue.json"),
  ready: () => workstation.ready(),
  onFinished: (record) => void notify?.({ job: store.view(record) }),
  log,
});
const jobs = new Jobs({
  store,
  queue,
  projects,
  reserveBytes: config.reserveBytes,
});
const workstation: Workstation = new Workstation({
  config,
  paths,
  store,
  queue,
  jobs,
  containers,
});
const terminals = new Terminals({
  containers,
  run: exec,
  statePath: join(paths.meta, "terminals.json"),
  tclWork: paths.tclWork,
  snapshot: (id, destination) => projects.snapshot(id, destination),
  idleMs: config.terminalIdleMs,
  log,
});
const parts = new Parts({
  path: join(paths.meta, "parts.json"),
  version: () => installedVersion(config.toolsRoot),
  containers,
  log,
});
const services: Services = {
  store,
  queue,
  jobs,
  projects,
  git,
  parts,
  terminals,
  workstation,
  log,
};

await store.removeAbandoned();
await projects.start();
await terminals.start();
await queue.start();

const server = Bun.serve({
  fetch: createApp(services, { token: config.token, version: VERSION }).fetch,
  hostname: config.host,
  port: config.port,
  // Long polls and large downloads outlast any finite value.
  idleTimeout: 0,
  maxRequestBodySize: 300 * 1024 * 1024,
});

const socketPath = join(paths.socketDir, "agent.sock");
await rm(socketPath, { recursive: true, force: true });
const shellServer = Bun.serve({
  fetch: createShellApp(services).fetch,
  unix: socketPath,
  // Ten seconds by default, shorter than a long poll or a snapshot.
  idleTimeout: 0,
});
await chmod(socketPath, 0o600);

console.log(
  JSON.stringify({
    level: "info",
    message: "vivado-agent listening",
    version: VERSION,
    host: config.host,
    port: config.port,
  }),
);

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  terminals.stop();
  await Promise.all([queue.stop(), server.stop(true), shellServer.stop(true)]);
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
