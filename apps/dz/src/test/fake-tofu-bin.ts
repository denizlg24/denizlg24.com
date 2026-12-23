/**
 * The stand-in tofu executable, started by the wrappers `FakeTofu.install`
 * writes. Records each invocation as it starts, then exits with a configured
 * code; when told to hold it stays up until released or signalled.
 */
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";

import {
  type FakeTofuConfig,
  fakeTofuConfigSchema,
  type Invocation,
} from "./fake-tofu-protocol";

const dir = process.env.FAKE_TOFU_DIR ?? "";
const args = process.argv.slice(2);
const configPath = join(dir, "config.json");
const config: FakeTofuConfig = existsSync(configPath)
  ? fakeTofuConfigSchema.parse(JSON.parse(readFileSync(configPath, "utf8")))
  : {};

const chdir = args[0]?.startsWith("-chdir=")
  ? args[0].slice("-chdir=".length)
  : null;
const subcommand = args[chdir === null ? 0 : 1];
const isInit = subcommand === "init";
const moduleDir = resolve(process.cwd(), chdir ?? ".");

const files: Record<string, string> = {};
for (const entry of readdirSync(moduleDir, {
  recursive: true,
  withFileTypes: true,
})) {
  if (!entry.isFile()) continue;
  const path = join(entry.parentPath, entry.name);
  files[relative(moduleDir, path)] = readFileSync(path, "utf8");
}
const env: Record<string, string> = {};
for (const [name, value] of Object.entries(process.env)) {
  if (value !== undefined) env[name] = value;
}

async function unlock(): Promise<void> {
  const basic = Buffer.from(
    `${process.env.TF_HTTP_USERNAME}:${process.env.TF_HTTP_PASSWORD}`,
  ).toString("base64");
  let outcome: string;
  try {
    const response = await fetch(process.env.TF_HTTP_UNLOCK_ADDRESS ?? "", {
      method: "POST",
      headers: { Authorization: `Basic ${basic}` },
      body: '{"ID":"lock-1"}',
    });
    outcome = String(response.status);
  } catch (error) {
    outcome = String(error);
  }
  writeFileSync(join(dir, "unlock"), outcome);
}

let signalled = false;
function onSignal(signal: "SIGINT" | "SIGTERM"): void {
  appendFileSync(join(dir, "signals"), `${signal}\n`);
  if (signalled) return;
  signalled = true;
  // Long enough for a proxy that stops on the signal to be gone, and for a
  // second delivery of the same signal to be counted.
  setTimeout(async () => {
    if (config.unlockOnSignal) await unlock();
    process.exit(config.signalExit ?? 1);
  }, 300);
}
process.on("SIGINT", () => onSignal("SIGINT"));
process.on("SIGTERM", () => onSignal("SIGTERM"));

const invocation: Invocation = {
  as: process.env.FAKE_TOFU_AS ?? "",
  args,
  isInit,
  cwd: process.cwd(),
  env,
  files,
};
appendFileSync(join(dir, "log.jsonl"), `${JSON.stringify(invocation)}\n`);

const kind = isInit ? "INIT" : "CMD";
process.stdout.write(`${kind}-STDOUT-MARKER\n`);
process.stderr.write(`${kind}-STDERR-MARKER\n`);

if (config.hold === (isInit ? "init" : "command")) {
  const deadline = Date.now() + 20_000;
  while (
    signalled ||
    (!existsSync(join(dir, "release")) && Date.now() < deadline)
  ) {
    await Bun.sleep(10);
  }
}
process.exit(isInit ? (config.initExit ?? 0) : (config.exit ?? 0));
