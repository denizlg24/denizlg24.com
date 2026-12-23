import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { deriveSmbPrincipal, generateSmbSecret } from "@repo/cloud-core";

import { createSmbAgent } from "./smb-agent";

const ACCOUNT_ID = "30000000-0000-4000-8000-000000000003";
const PRINCIPAL = "dc-macbook-0123abcd";
const SECRET = "Abcdefghijklmnopqrstuvwxyz-_0123";

let directory = "";
let script = "";
let log = "";

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "smb-agent-"));
  script = join(directory, "posix-smb-credential.sh");
  log = join(directory, "calls");
  await install();
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

/** Stands in for the installed script: records how it was called. */
async function install(
  options: { exitCode?: number; stderr?: string; list?: string } = {},
): Promise<void> {
  await writeFile(
    script,
    [
      "#!/bin/bash",
      `printf 'argv:%s\\n' "$*" >> "${log}"`,
      `printf 'secret:%s\\n' "\${POSIX_SMB_SECRET-}" >> "${log}"`,
      `printf '%s' '${options.stderr ?? ""}' >&2`,
      `[[ " $* " == *" list "* ]] && printf '%s' '${options.list ?? '{"principals":[]}'}'`,
      `exit ${options.exitCode ?? 0}`,
      "",
    ].join("\n"),
  );
  await chmod(script, 0o755);
}

const provision = (overrides: Partial<Record<string, string>> = {}) =>
  createSmbAgent(script).provision({
    accountId: overrides.accountId ?? ACCOUNT_ID,
    principal: overrides.principal ?? PRINCIPAL,
    secret: overrides.secret ?? SECRET,
  });

async function failure(attempt: Promise<unknown>): Promise<Error> {
  try {
    await attempt;
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error("expected a rejection");
}

describe("the host's SMB agent", () => {
  it("names the account in the arguments and keeps the secret out of them", async () => {
    await provision();
    const calls = await readFile(log, "utf8");
    const argv = calls.split("\n").find((line) => line.startsWith("argv:"));
    expect(argv).toContain(`provision --principal ${PRINCIPAL}`);
    expect(argv).toContain(`--account-id ${ACCOUNT_ID}`);
    expect(argv).not.toContain(SECRET);
    expect(calls).toContain(`secret:${SECRET}`);
  });

  it("accepts whatever the API derives for a device", async () => {
    for (const name of [
      "MacBook",
      "Ana's iPhone 17",
      "PC",
      "9",
      "x".repeat(255),
    ])
      await provision({
        principal: deriveSmbPrincipal(name),
        secret: generateSmbSecret(),
      });
  });

  it("revokes by principal", async () => {
    await createSmbAgent(script).revoke(PRINCIPAL);
    expect(await readFile(log, "utf8")).toContain(
      `revoke --principal ${PRINCIPAL}`,
    );
  });

  it("reads back the principals the script lists", async () => {
    await install({ list: `{"principals":["${PRINCIPAL}"]}` });
    expect(await createSmbAgent(script).principals()).toEqual([PRINCIPAL]);
  });

  it("rejects a listing it cannot read rather than reporting none", async () => {
    // "No accounts" would tell the sweep there is nothing left to revoke.
    for (const list of ["", "not json", "{}"]) {
      await install({ list });
      await failure(createSmbAgent(script).principals());
    }
  });

  it("runs nothing for a principal that is not a plain device name", async () => {
    for (const principal of [
      "",
      "root",
      "../../etc/passwd",
      "dc-a/b-0123abcd",
      "dc-a b-0123abcd",
      "dc-a;id-0123abcd",
      "dc-$(id)-0123abcd",
      "--dry-run",
      "-dc-a-0123abcd",
      "dc-a-0123abcd\nroot",
      "dc-a-0123abcd\n",
      "dc-a\u0000-0123abcd",
    ]) {
      await failure(provision({ principal }));
      await failure(createSmbAgent(script).revoke(principal));
    }
    expect(existsSync(log)).toBe(false);
  });

  it("runs nothing for a principal too long to be a derived one", async () => {
    // Derived principals fit a Unix account name, which is at most 32 bytes.
    const principal = `dc-${"a".repeat(10_000)}-0123abcd`;
    await failure(provision({ principal }));
    await failure(createSmbAgent(script).revoke(principal));
    expect(existsSync(log)).toBe(false);
  });

  it("runs nothing for an account id that is not a UUID", async () => {
    for (const accountId of [
      "",
      "..",
      "shared",
      `${ACCOUNT_ID}/../shared`,
      `${ACCOUNT_ID}\n`,
      "$(id)",
    ]) {
      await failure(provision({ accountId }));
    }
    expect(existsSync(log)).toBe(false);
  });

  it("runs nothing for an empty secret", async () => {
    await failure(provision({ secret: "" }));
    expect(existsSync(log)).toBe(false);
  });

  it("rejects when the script fails, without repeating the secret", async () => {
    await install({ exitCode: 3, stderr: `refused ${SECRET}` });
    const error = await failure(provision());
    expect(error.message).not.toContain(SECRET);
    await failure(createSmbAgent(script).revoke(PRINCIPAL));
  });

  it("rejects when the script is not installed", async () => {
    await rm(script);
    await failure(provision());
    await failure(createSmbAgent(script).revoke(PRINCIPAL));
    await failure(createSmbAgent(script).principals());
  });
});
