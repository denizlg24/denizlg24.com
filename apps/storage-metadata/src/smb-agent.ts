import { existsSync } from "node:fs";

import { redactSecret, type SmbHostAgent } from "@repo/cloud-core";

const PRINCIPAL = /^dc-[a-z0-9-]+-[0-9a-f]{8}$/;
const ACCOUNT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A Unix account name is at most 32 bytes. */
const MAX_PRINCIPAL_LENGTH = 32;

function assertPrincipal(principal: string): void {
  if (principal.length > MAX_PRINCIPAL_LENGTH || !PRINCIPAL.test(principal)) {
    throw new SmbAgentError("Refusing a principal that is not derived");
  }
}

export class SmbAgentError extends Error {}

const INSTALLED_SCRIPT = "/usr/local/lib/deniz-cloud/posix-smb-credential.sh";

/**
 * Where the credential script is installed; every call checks it exists. The
 * default path means installing SMB needs no change to this service's
 * environment, and so no restart of it.
 */
export function smbScriptPath(
  env: Record<string, string | undefined> = process.env,
): string {
  const configured = env.STORAGE_SMB_SCRIPT?.trim();
  if (configured) {
    if (!configured.startsWith("/")) {
      throw new Error("STORAGE_SMB_SCRIPT must be an absolute path");
    }
    return configured;
  }
  return INSTALLED_SCRIPT;
}

export type SmbProvisioningAgent = Pick<
  SmbHostAgent,
  "provision" | "revoke" | "principals"
>;

/**
 * Runs the host's SMB credential script.
 *
 * Both arguments are validated here as well as in the script. This process is
 * root and the values arrive over a socket, so treating the script's own
 * checks as the only guard would make a bug in this file a root-level command
 * injection. The secret goes through the environment rather than argv, where
 * it would be visible in /proc to every user on the host.
 */
export function createSmbAgent(scriptPath: string): SmbProvisioningAgent {
  const run = async (
    args: readonly string[],
    env: Record<string, string> = {},
  ): Promise<string> => {
    if (!existsSync(scriptPath)) {
      throw new SmbAgentError("SMB drives are not installed on this host");
    }
    const child = Bun.spawn(["bash", scriptPath, ...args], {
      env: { ...process.env, ...env },
      stderr: "pipe",
      stdout: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (code !== 0) {
      // Nothing the script's tools print may carry the secret onwards, and the
      // blob is bounded.
      const detail = redactSecret(stderr, env.POSIX_SMB_SECRET ?? "");
      throw new SmbAgentError(
        `SMB script failed (${code}): ${detail.trim().slice(0, 300)}`,
      );
    }
    return stdout;
  };

  return {
    async provision(input) {
      assertPrincipal(input.principal);
      if (!ACCOUNT_ID.test(input.accountId)) {
        throw new SmbAgentError("Refusing a malformed account id");
      }
      if (input.secret.length < 24) {
        throw new SmbAgentError("Refusing a short SMB secret");
      }
      // smbpasswd reads the secret as a line.
      if (/[\n\r\0]/.test(input.secret)) {
        throw new SmbAgentError("Refusing a malformed SMB secret");
      }
      await run(
        [
          "--execute",
          "provision",
          "--principal",
          input.principal,
          "--account-id",
          input.accountId,
        ],
        { POSIX_SMB_SECRET: input.secret },
      );
    },
    async revoke(principal) {
      assertPrincipal(principal);
      await run(["--execute", "revoke", "--principal", principal]);
    },
    async principals() {
      const output: unknown = JSON.parse(await run(["--execute", "list"]));
      if (
        typeof output !== "object" ||
        output === null ||
        !("principals" in output) ||
        !Array.isArray(output.principals)
      ) {
        throw new SmbAgentError("SMB script returned no principal list");
      }
      const names = output.principals.filter(
        (name): name is string => typeof name === "string",
      );
      if (names.length !== output.principals.length) {
        throw new SmbAgentError("SMB script returned a malformed principal");
      }
      return names.filter((name) => PRINCIPAL.test(name));
    },
  };
}
