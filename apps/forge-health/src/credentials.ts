import { readFile } from "node:fs/promises";
import { join } from "node:path";

export type CredentialReader = (name: string) => Promise<string>;

const CREDENTIAL_NAME = /^[A-Za-z0-9._-]+$/;

/**
 * Reads `$CREDENTIALS_DIRECTORY/<name>`, which systemd populates from
 * `ImportCredential=`. The name is validated so a config value can never walk
 * out of the directory.
 */
export function createCredentialReader(
  directory: string | undefined,
  read: (path: string) => Promise<string> = (path) => readFile(path, "utf8"),
): CredentialReader {
  return async (name) => {
    if (!directory) {
      throw new Error(`CREDENTIALS_DIRECTORY is not set; cannot read ${name}`);
    }
    if (!CREDENTIAL_NAME.test(name) || name.startsWith(".")) {
      throw new Error(`invalid credential name ${name}`);
    }
    const value = (await read(join(directory, name))).trim();
    if (!value) throw new Error(`credential ${name} is empty`);
    return value;
  };
}

/**
 * A lazily-read, cached credential. A failed read is not cached, so a
 * credential that appears after the sentinel started is picked up on the next
 * sample instead of needing a restart.
 */
export function lazyCredential(
  read: CredentialReader,
  name: string,
): () => Promise<string> {
  let cached: string | null = null;
  return async () => {
    if (cached === null) cached = await read(name);
    return cached;
  };
}
