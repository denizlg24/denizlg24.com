import { createHmac } from "node:crypto";

import type {
  AgentDeploymentRequest,
  AgentPromotion,
  DeploymentBuildRecord,
} from "@repo/schemas/cloud";

import type { BuildLog } from "./build-log";
import { type Exec, execOrThrow } from "./exec";

/** Docker hands these to a build whether or not it declares them. */
const UNDECLARED_ARGS = [
  "ALL_PROXY",
  "FTP_PROXY",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
].flatMap((name) => [name, name.toLowerCase()]);
/** Read by BuildKit itself. */
const BUILDKIT_ARGS = ["BUILDKIT_SYNTAX", "SOURCE_DATE_EPOCH"];

/**
 * The environment variables a Dockerfile's build can read, or null when it can
 * read all of them by mounting a secret. A name that is only mentioned in a
 * heredoc is listed too, which refuses a promotion at worst.
 */
export function buildArguments(dockerfile: string): string[] | null {
  if (/--mount=\S*type=secret/i.test(dockerfile)) return null;
  const names = new Set([...UNDECLARED_ARGS, ...BUILDKIT_ARGS]);
  const lines = dockerfile.split(/\r?\n/);
  // Only the comments a Dockerfile opens with can be parser directives.
  const body = lines.findIndex((line) => !/^\s*#/.test(line));
  const backtick = lines
    .slice(0, body === -1 ? lines.length : body)
    .some((line) => /^\s*#\s*escape\s*=\s*`\s*$/i.test(line));
  const instructions = lines
    // Neither comments nor empty lines end a continued instruction.
    .filter((line) => !/^\s*(#|$)/.test(line))
    .join("\n")
    .replace(backtick ? /`[ \t]*\n/g : /\\[ \t]*\n/g, " ")
    .split("\n");
  for (const instruction of instructions) {
    const declared = /^\s*ARG\s+(.*)$/i.exec(instruction)?.[1];
    if (declared === undefined) continue;
    const words = declared.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|\S)+/g) ?? [];
    for (const word of words) {
      const name = word.split("=")[0];
      if (name) names.add(name);
    }
  }
  return [...names].sort();
}

/** Keyed, because a digest of a short secret could be guessed from the row. */
export function buildInputsKey(agentToken: string): string {
  return createHmac("sha256", agentToken).update("build-inputs").digest("hex");
}

/**
 * What went into an image besides the base images: the commit, how it was
 * built, and the values its build could read. Equal digests mean a rebuild
 * would have been given the same things.
 */
export function buildInputsDigest(input: {
  key: string;
  request: Pick<AgentDeploymentRequest, "repository" | "build">;
  builder: DeploymentBuildRecord["builder"];
  args: string[] | null;
  env: Record<string, string>;
}): string {
  const { builder, env, request } = input;
  const { build, repository } = request;
  const names = [...(input.args ?? Object.keys(env))].sort();
  return createHmac("sha256", input.key)
    .update(
      JSON.stringify([
        repository.owner,
        repository.name,
        repository.sha,
        builder,
        build.rootDirectory ?? null,
        build.dockerfilePath ?? null,
        build.installCommand ?? null,
        build.buildCommand ?? null,
        build.runtime ?? null,
        build.runtimeVersion ?? null,
        // A Dockerfile image gets its start command at `docker run`.
        builder === "nixpacks" ? (build.startCommand ?? null) : null,
        names.map((name) => [
          name,
          Object.hasOwn(env, name) ? env[name] : null,
        ]),
      ]),
    )
    .digest("hex");
}

export class PromotionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PromotionError";
  }
}

/**
 * Puts an image another deployment built under this one's tag. Never builds:
 * the caller asked for the image that was checked, and a rebuild is another.
 */
export async function promoteImage(options: {
  promotion: AgentPromotion;
  request: AgentDeploymentRequest;
  env: Record<string, string>;
  key: string;
  imageTag: string;
  exec: Exec;
  log: BuildLog;
  signal: AbortSignal;
}): Promise<void> {
  const { exec, log, promotion, signal } = options;
  const { record } = promotion;
  const inputs = buildInputsDigest({
    key: options.key,
    request: options.request,
    builder: record.builder,
    args: record.args,
    env: options.env,
  });
  if (inputs !== record.inputs) {
    throw new PromotionError(
      `the image of deployment ${promotion.deploymentId} was built from other inputs than this deployment has; deploy without promoting it`,
    );
  }

  const local = await exec({
    command: ["docker", "image", "inspect", record.imageId, "--format", "ok"],
    signal,
    timeoutMs: 30_000,
  });
  let source = record.imageId;
  if (local.exitCode !== 0) {
    if (promotion.reference === null) {
      throw new PromotionError(
        `the image of deployment ${promotion.deploymentId} is no longer on this host and was never archived`,
      );
    }
    source = promotion.reference;
    // By digest, so what arrives is what was archived.
    await execOrThrow(exec, "pull promoted image", {
      command: ["docker", "pull", "--quiet", source],
      signal,
      timeoutMs: 10 * 60_000,
    });
  }
  await execOrThrow(exec, "tag promoted image", {
    command: ["docker", "tag", source, options.imageTag],
    signal,
    timeoutMs: 30_000,
  });
  log.note(
    `promoted ${source} from deployment ${promotion.deploymentId} as ${options.imageTag}; nothing was built`,
  );
}
