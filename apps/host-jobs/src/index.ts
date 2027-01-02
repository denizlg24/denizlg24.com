import { lstatSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createApp, hostMemoryAvailable } from "./app";
import { configFromEnv, pathsFor } from "./config";
import { exec } from "./exec";
import { createNotifier } from "./notify";
import { Queue } from "./queue";
import { JobStore } from "./store";
import { Units } from "./units";
import { Workspaces } from "./workspaces";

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
// `forge-agent-install` made them, with the group that lets jobs in.
for (const path of Object.values(paths)) {
  await mkdir(path, { recursive: true, mode: 0o770 });
}

const store = new JobStore(paths.jobs, log);
await store.load();
const units = new Units({
  jobsRoot: paths.jobs,
  cgroupRoot: config.cgroupRoot,
  slice: config.slice,
  run: exec,
});
const notify = config.notify ? createNotifier(config.notify, log) : null;
const capacity = { cpus: config.cpus, memoryGb: config.memoryGb };
const queue = new Queue({
  store,
  units,
  workspacePath: (id) => join(paths.workspaces, id),
  workspaceExists: (id) =>
    lstatSync(join(paths.workspaces, id), {
      throwIfNoEntry: false,
    })?.isDirectory() ?? false,
  statePath: join(paths.meta, "queue.json"),
  capacity,
  reserve: {
    memoryBytes: config.reserveMemoryBytes,
    diskBytes: config.reserveDiskBytes,
  },
  memoryAvailable: hostMemoryAvailable,
  bootId: await readFile("/proc/sys/kernel/random/boot_id", "utf8").then(
    (text) => text.trim(),
    () => "unknown",
  ),
  onFinished: (record) => void notify?.({ job: store.view(record) }),
  log,
});
const workspaces = new Workspaces({ paths, store, queue, units, log });

await queue.start();
void workspaces.emptyTrash();

const server = Bun.serve({
  fetch: createApp(
    {
      store,
      queue,
      workspaces,
      capacity,
      memoryAvailable: hostMemoryAvailable,
      log,
    },
    { token: config.token, version: VERSION },
  ).fetch,
  hostname: config.host,
  port: config.port,
  // Long polls and large downloads outlast any finite value.
  idleTimeout: 0,
  maxRequestBodySize: 1024 ** 3 + 1024 ** 2,
});

console.log(
  JSON.stringify({
    level: "info",
    message: "host-jobs listening",
    version: VERSION,
    host: config.host,
    port: config.port,
  }),
);

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  await Promise.all([queue.stop(), server.stop(true)]);
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
