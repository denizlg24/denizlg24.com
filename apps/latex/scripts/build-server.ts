import { spawn } from "node:child_process";
import { resolve } from "node:path";

const app = resolve(import.meta.dir, "..");
const built = await Bun.build({
  entrypoints: [resolve(app, "server/main.ts")],
  outdir: resolve(app, "dist"),
  naming: "server.mjs",
  target: "node",
  format: "esm",
  // `server-only` is empty under this condition and throws without it.
  conditions: ["react-server"],
  external: ["pg-native", "bufferutil", "utf-8-validate"],
});
if (!built.success) {
  for (const log of built.logs) console.error(log);
  process.exit(1);
}

if (process.argv.includes("--dev")) {
  const child = spawn("node", ["dist/server.mjs", "--dev"], {
    cwd: app,
    stdio: "inherit",
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => child.kill(signal));
  child.on("exit", (code) => process.exit(code ?? 0));
}
