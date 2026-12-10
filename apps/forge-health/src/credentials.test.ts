import { describe, expect, it } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createCredentialReader, lazyCredential } from "./credentials";

const DIRECTORY = "/run/credentials/forge-health.service";

function recordingRead(contents: Record<string, string>): {
  read: (path: string) => Promise<string>;
  paths: string[];
} {
  const paths: string[] = [];
  return {
    paths,
    read: async (path) => {
      paths.push(path);
      const value = contents[path];
      if (value === undefined) throw new Error(`ENOENT: ${path}`);
      return value;
    },
  };
}

async function settle(
  run: () => Promise<string>,
): Promise<{ ok: true; value: string } | { ok: false }> {
  try {
    return { ok: true, value: await run() };
  } catch {
    return { ok: false };
  }
}

describe("createCredentialReader", () => {
  it("reads the named file inside the directory", async () => {
    const fs = recordingRead({ [`${DIRECTORY}/postgres-url`]: "postgres://x" });
    const read = createCredentialReader(DIRECTORY, fs.read);
    expect(await read("postgres-url")).toBe("postgres://x");
    expect(fs.paths).toEqual([`${DIRECTORY}/postgres-url`]);
  });

  it("reads a real file from disk by default", async () => {
    const directory = await mkdtemp(join(tmpdir(), "forge-health-cred-"));
    try {
      await writeFile(join(directory, "api-token"), "token-value");
      const read = createCredentialReader(directory);
      const result = await settle(() => read("api-token"));
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value.trim()).toBe("token-value");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  for (const name of [
    "../x",
    "../../etc/shadow",
    "/etc/passwd",
    "a/b",
    "nested/../../x",
    "..",
    ".",
    "",
  ]) {
    it(`rejects ${JSON.stringify(name)} without reading anything`, async () => {
      const fs = recordingRead({});
      const read = createCredentialReader(DIRECTORY, fs.read);
      expect((await settle(() => read(name))).ok).toBe(false);
      expect(fs.paths).toEqual([]);
    });
  }

  it("reads a credstore-imported name prefixed forge-health.", async () => {
    const fs = recordingRead({
      [`${DIRECTORY}/forge-health.postgres-url`]:
        "postgres://forge_health@pi:5433/db",
    });
    const read = createCredentialReader(DIRECTORY, fs.read);
    expect(await read("forge-health.postgres-url")).toBe(
      "postgres://forge_health@pi:5433/db",
    );
    expect(fs.paths).toEqual([`${DIRECTORY}/forge-health.postgres-url`]);
  });

  it("rejects a prefixed name that still escapes the directory", async () => {
    const fs = recordingRead({});
    const read = createCredentialReader(DIRECTORY, fs.read);
    expect((await settle(() => read("forge-health./../x"))).ok).toBe(false);
    expect(fs.paths).toEqual([]);
  });

  it("rejects when the file is missing", async () => {
    const read = createCredentialReader(DIRECTORY, recordingRead({}).read);
    expect((await settle(() => read("missing"))).ok).toBe(false);
  });
});

describe("lazyCredential", () => {
  it("does not read at construction", () => {
    let reads = 0;
    lazyCredential(async () => {
      reads += 1;
      return "secret";
    }, "api-token");
    expect(reads).toBe(0);
  });

  it("reads the named credential on first use", async () => {
    const names: string[] = [];
    const get = lazyCredential(async (name) => {
      names.push(name);
      return "secret";
    }, "api-token");
    expect(await get()).toBe("secret");
    expect(names).toEqual(["api-token"]);
  });

  it("caches a successful read", async () => {
    let reads = 0;
    const get = lazyCredential(async () => {
      reads += 1;
      return "secret";
    }, "api-token");
    await get();
    await get();
    await get();
    expect(reads).toBe(1);
  });

  it("does not cache a failed read, so a credential that appears later is picked up", async () => {
    let available = false;
    const get = lazyCredential(async () => {
      if (!available) throw new Error("ENOENT");
      return "secret";
    }, "api-token");
    expect((await settle(get)).ok).toBe(false);
    available = true;
    expect(await get()).toBe("secret");
  });
});
