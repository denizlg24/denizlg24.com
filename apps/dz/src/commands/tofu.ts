import { resolve } from "node:path";
import { usesGithub } from "../auth/github";
import { tokenSource } from "../auth/session";
import type { Command, Ctx } from "../command";
import { CliError } from "../errors";
import { type Backend, redirectBackend } from "../tofu/backend";
import { PROXY_USERNAME, type Proxy, startProxy } from "../tofu/proxy";

function tofuBinary(): string {
  const configured = process.env.DZ_TOFU;
  if (configured) return configured;
  const found = Bun.which("tofu") ?? Bun.which("terraform");
  if (!found) {
    throw new CliError(
      "TOFU_NOT_FOUND",
      "No tofu or terraform on PATH; install one or set DZ_TOFU",
    );
  }
  return found;
}

const FORWARDED_SIGNALS = ["SIGINT", "SIGTERM"] as const;
type ForwardedSignal = (typeof FORWARDED_SIGNALS)[number];
const SIGNAL_EXIT: Record<ForwardedSignal, number> = {
  SIGINT: 130,
  SIGTERM: 143,
};

/** Long-lived or real credentials the child has no use for behind the proxy. */
const WITHHELD = [
  "DZ_CLIENT_SECRET",
  "DZ_ACCESS_TOKEN_COMMAND",
  "DENIZ_CLIENT_SECRET",
];
/** Anything that would let the child mint a token of its own on a runner. */
const GITHUB_VARIABLES = /^(ACTIONS_ID_TOKEN_|DZ_GITHUB_)/;

function childDirectory(globals: string[]): string {
  const chdir = globals.filter((arg) => arg.startsWith("-chdir=")).at(-1);
  return resolve(chdir ? chdir.slice("-chdir=".length) : ".");
}

async function runTofu(ctx: Ctx): Promise<number> {
  const args = ctx.args[0] === "--" ? ctx.args.slice(1) : ctx.args;
  const at = args.findIndex((arg) => !arg.startsWith("-"));
  const globals = at < 0 ? [] : args.slice(0, at);
  const [subcommand, ...rest] = at < 0 ? args : args.slice(at);
  const binary = tofuBinary();
  const source = tokenSource(ctx.settings);
  // Fail before tofu starts when there is no way to get a token at all.
  await source.token({});

  // At a terminal the child shares dz's process group, so Ctrl-C already
  // reaches it and forwarding would be a second interrupt, which makes tofu
  // quit without unlocking. Elsewhere it gets its own group and dz forwards.
  const detached = !process.stdin.isTTY;
  let child: Bun.Subprocess | null = null;
  let interrupted: ForwardedSignal | null = null;
  const forward = (signal: ForwardedSignal) => {
    interrupted = signal;
    if (detached || signal === "SIGTERM") child?.kill(signal);
  };
  const listeners = FORWARDED_SIGNALS.map((signal) => {
    const listener = () => forward(signal);
    process.on(signal, listener);
    return { signal, listener };
  });

  let proxy: Proxy | null = null;
  let backend: Backend | null = null;
  try {
    proxy = await startProxy({ apiUrl: ctx.settings.apiUrl, source });
    backend = await redirectBackend({
      directory: childDirectory(globals),
      apiUrl: ctx.settings.apiUrl,
      proxyUrl: proxy.url,
      credentials: { username: PROXY_USERNAME, password: proxy.secret },
    });
    const env: Record<string, string | undefined> = {
      ...process.env,
      ...backend.env,
      DENIZ_API_URL: proxy.url,
      DENIZ_TOKEN: proxy.secret,
    };
    for (const name of WITHHELD) delete env[name];
    if (usesGithub(ctx.settings)) {
      for (const name of Object.keys(env)) {
        if (GITHUB_VARIABLES.test(name)) delete env[name];
      }
    }

    if (subcommand !== "init") {
      const init = Bun.spawn(
        [binary, ...globals, "init", "-input=false", "-reconfigure"],
        { env, detached, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
      );
      child = init;
      const [stdout, stderr, code] = await Promise.all([
        new Response(init.stdout).text(),
        new Response(init.stderr).text(),
        init.exited,
      ]);
      if (code !== 0) {
        process.stdout.write(stdout);
        process.stderr.write(stderr);
        return code;
      }
      if (interrupted) return SIGNAL_EXIT[interrupted];
    }
    const forwarded =
      subcommand === "init"
        ? [
            ...globals,
            "init",
            ...(rest.includes("-reconfigure") ? [] : ["-reconfigure"]),
            ...rest,
          ]
        : args;
    const main = Bun.spawn([binary, ...forwarded], {
      env,
      detached,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    child = main;
    return await main.exited;
  } finally {
    for (const { signal, listener } of listeners) {
      process.off(signal, listener);
    }
    await backend?.restore();
    await proxy?.close();
  }
}

const summary =
  "Run tofu with the state backend and the provider behind a token-refreshing proxy";
const usage = "[--] <tofu args…>";

export const tofuCommands: Command[] = [
  {
    path: ["tofu"],
    summary,
    usage,
    rawArgs: true,
    run: runTofu,
  },
  {
    path: ["tf"],
    summary: "Alias of `tofu`",
    usage,
    rawArgs: true,
    run: runTofu,
  },
];
