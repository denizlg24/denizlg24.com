import { describe, expect, it } from "bun:test";

import { z } from "zod";

import pkg from "../package.json";
import app from "./index";

describe("GET /healthz", () => {
  it("returns ok status and version", async () => {
    const res = await app.request("/healthz");

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", version: pkg.version });
  });

  // The admin shell polls this cross-origin with `credentials: "include"` to
  // decide whether the Pi is reachable. A response missing either header is
  // discarded by the browser and rejects like a dead host, which is
  // indistinguishable from the Pi actually being down.
  it("allows credentialed cross-origin reads from a trusted origin", async () => {
    const res = await app.request("/healthz", {
      headers: { Origin: "http://localhost:3002" },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(
      "http://localhost:3002",
    );
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
    expect(res.headers.get("vary")).toBe("Origin");
  });

  it("does not grant CORS to an untrusted origin", async () => {
    const res = await app.request("/healthz", {
      headers: { Origin: "https://evil.example" },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
  });

  it("allows the Forge dashboard on its generated deployment hostname", async () => {
    const origin = "https://forge-server-main-tvsjfx.denizlg24.com";
    const res = await app.request("/healthz", {
      headers: { Origin: origin },
    });

    expect(res.headers.get("access-control-allow-origin")).toBe(origin);
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
  });

  it("does not let a lookalike hostname through the Forge wildcard", async () => {
    const res = await app.request("/healthz", {
      headers: {
        Origin: "https://forge-server-main.evil.denizlg24.com",
      },
    });

    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("reports the deployed image version", async () => {
    const previousVersion = process.env.APP_VERSION;
    process.env.APP_VERSION = "test-sha";

    try {
      const res = await app.request("/healthz");

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        status: "ok",
        version: "test-sha",
      });
    } finally {
      if (previousVersion === undefined) {
        delete process.env.APP_VERSION;
      } else {
        process.env.APP_VERSION = previousVersion;
      }
    }
  });
});

/**
 * The server options are read when the module loads, so each case imports the
 * entry point in a fresh Bun process with its own environment.
 */
const loadedServerSchema = z.object({
  present: z.boolean(),
  value: z.string().nullable(),
});

function loadedHostname(
  apiHostname: string | undefined,
): z.infer<typeof loadedServerSchema> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== "API_HOSTNAME") env[key] = value;
  }
  if (apiHostname !== undefined) env.API_HOSTNAME = apiHostname;
  const script = [
    `const mod = await import(${JSON.stringify(`${import.meta.dir}/index.ts`)});`,
    "const server = mod.default;",
    "console.log(JSON.stringify({ present: 'hostname' in server, value: server.hostname ?? null }));",
    "process.exit(0);",
  ].join("\n");
  const result = Bun.spawnSync({
    cmd: [process.execPath, "--no-env-file", "-e", script],
    cwd: `${import.meta.dir}/..`,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const lines = result.stdout.toString().trim().split("\n");
  const last = lines.at(-1) ?? "";
  if (result.exitCode !== 0 || !last.startsWith("{")) {
    throw new Error(
      `importing the entry point failed (${result.exitCode}): ${result.stderr.toString()}`,
    );
  }
  return loadedServerSchema.parse(JSON.parse(last));
}

describe("server hostname", () => {
  it("binds the interface named by API_HOSTNAME", () => {
    expect(loadedHostname("127.0.0.1")).toEqual({
      present: true,
      value: "127.0.0.1",
    });
  });

  it("carries no hostname when API_HOSTNAME is unset", () => {
    expect(loadedHostname(undefined).present).toBe(false);
  });

  it("carries no hostname when API_HOSTNAME is empty", () => {
    expect(loadedHostname("").present).toBe(false);
  });
});
