import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAccessToken } from "../auth/session";
import type { Command, Ctx } from "../command";
import { CliError } from "../errors";
import { hclValue } from "../terraform/hcl";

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

async function runTofu(ctx: Ctx): Promise<number> {
  const args = ctx.args[0] === "--" ? ctx.args.slice(1) : ctx.args;
  const binary = tofuBinary();
  const token = await getAccessToken(ctx.settings);
  const env = {
    ...process.env,
    DENIZ_API_URL: ctx.settings.apiUrl,
    DENIZ_TOKEN: token,
  };

  const directory = await mkdtemp(join(tmpdir(), "dz-tofu-"));
  const backendConfig = join(directory, "backend.hcl");
  // The child shares the terminal's process group and handles its own
  // interrupts; dz stays alive to propagate the exit code and clean up.
  const ignore = () => {};
  process.on("SIGINT", ignore);
  process.on("SIGTERM", ignore);
  try {
    // Bun.write ignores `mode`; writeFile applies it when it creates the file.
    await writeFile(
      backendConfig,
      `headers = ${hclValue({ Authorization: `Bearer ${token}` }, "")}\n`,
      { mode: 0o600, flag: "wx" },
    );
    if (args[0] !== "init") {
      const init = Bun.spawn(
        [
          binary,
          "init",
          "-input=false",
          "-reconfigure",
          `-backend-config=${backendConfig}`,
        ],
        { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
      );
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
    }
    const forwarded =
      args[0] === "init"
        ? [
            "init",
            ...(args.includes("-reconfigure") ? [] : ["-reconfigure"]),
            `-backend-config=${backendConfig}`,
            ...args.slice(1),
          ]
        : args;
    const main = Bun.spawn([binary, ...forwarded], {
      env,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    return await main.exited;
  } finally {
    process.off("SIGINT", ignore);
    process.off("SIGTERM", ignore);
    await rm(directory, { recursive: true, force: true });
  }
}

const summary =
  "Run tofu with a fresh access token for the state backend and the provider";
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
