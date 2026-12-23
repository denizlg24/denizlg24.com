/**
 * Reading and writing extended attributes.
 *
 * Bun exposes no xattr syscall binding, so the real backend shells out to
 * attr(1). That is acceptable here because protected metadata is touched once
 * per entry mutation and on projection scans — not on the byte path — and the
 * alternative is a native addon in a runtime that has to stay `bun build
 * --compile`-able for the host service.
 *
 * The interface exists so every consumer is testable on a machine with neither
 * `security.*` support nor attr(1) installed.
 */
export interface XattrBackend {
  get(path: string, key: string): Promise<string | null>;
  list(path: string): Promise<Record<string, string>>;
  set(path: string, key: string, value: string): Promise<void>;
  remove(path: string, key: string): Promise<void>;
  /** Carries a possibly binary value across; an absent key is skipped. */
  copy?(source: string, destination: string, key: string): Promise<void>;
}

export class XattrError extends Error {
  constructor(
    message: string,
    readonly code: "UNSUPPORTED" | "DENIED" | "NO_SPACE" | "IO",
  ) {
    super(message);
    this.name = "XattrError";
  }
}

/**
 * attr(1) escapes what it prints and interprets what it is given, unevenly:
 *
 * - a `-d` dump writes `=`, line breaks and backslashes in names as octal;
 * - `setfattr` decodes those sequences in `-n` and `-x`, `getfattr -n` does not;
 * - `-v` reads a `0x`, `0s` or quoted prefix and backslashes as encodings.
 *
 * So values only ever cross encoded, and names are escaped for `setfattr`.
 */
function unescapeName(name: string): string {
  return name.replace(/\\([0-7]{3})/g, (_, octal: string) =>
    String.fromCharCode(Number.parseInt(octal, 8)),
  );
}

const escapeName = (name: string): string => name.replaceAll("\\", "\\134");

/** `0s` with nothing after it sets no attribute at all, hence `0x` for empty. */
const encodeValue = (value: Buffer): string =>
  value.length === 0 ? "0x" : `0s${value.toString("base64")}`;

/** Splits a `-e hex` dump into real names and the bytes of their values. */
function parseDump(dump: string): [string, Buffer][] {
  return dump.split("\n").flatMap((line): [string, Buffer][] => {
    const separator = line.indexOf("=");
    if (line.startsWith("#") || separator === -1) return [];
    return [
      [
        unescapeName(line.slice(0, separator)),
        Buffer.from(line.slice(separator + 3), "hex"),
      ],
    ];
  });
}

function classify(stderr: string): XattrError["code"] {
  if (/No space left on device/i.test(stderr)) return "NO_SPACE";
  if (/Operation not supported/i.test(stderr)) return "UNSUPPORTED";
  if (/Permission denied|Operation not permitted/i.test(stderr)) {
    return "DENIED";
  }
  return "IO";
}

async function run(
  cmd: string[],
): Promise<{ code: number; stderr: string; stdout: string }> {
  const child = Bun.spawn(cmd, { stderr: "pipe", stdout: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stderr, stdout };
}

export class AttrCommandXattrBackend implements XattrBackend {
  async get(path: string, key: string): Promise<string | null> {
    const { code, stderr, stdout } = await run([
      "getfattr",
      "--only-values",
      "--absolute-names",
      "-n",
      key,
      "--",
      path,
    ]);
    if (code === 0) return stdout;
    // A key that is simply absent is not an error; every other failure is.
    if (/No such attribute|No data available/i.test(stderr)) return null;
    throw new XattrError(
      `getfattr ${key} on ${path} failed: ${stderr.trim()}`,
      classify(stderr),
    );
  }

  async list(path: string): Promise<Record<string, string>> {
    const { code, stderr, stdout } = await run([
      "getfattr",
      "-d",
      "-m-",
      "-e",
      "hex",
      "--absolute-names",
      "--",
      path,
    ]);
    if (code !== 0) {
      throw new XattrError(
        `getfattr -d on ${path} failed: ${stderr.trim()}`,
        classify(stderr),
      );
    }
    return Object.fromEntries(
      parseDump(stdout).map(([key, value]) => [key, value.toString()]),
    );
  }

  async set(path: string, key: string, value: string): Promise<void> {
    await this.write(path, key, Buffer.from(value));
  }

  private async write(path: string, key: string, value: Buffer): Promise<void> {
    const { code, stderr } = await run([
      "setfattr",
      "-n",
      escapeName(key),
      "-v",
      encodeValue(value),
      "--",
      path,
    ]);
    if (code !== 0) {
      throw new XattrError(
        `setfattr ${key} on ${path} failed: ${stderr.trim()}`,
        classify(stderr),
      );
    }
  }

  async copy(source: string, destination: string, key: string): Promise<void> {
    // Not --only-values: it ignores -e and prints the raw bytes.
    const { code, stderr, stdout } = await run([
      "getfattr",
      "--absolute-names",
      "-e",
      "hex",
      "-n",
      key,
      "--",
      source,
    ]);
    if (code !== 0) {
      if (/No such attribute|No data available/i.test(stderr)) return;
      throw new XattrError(
        `getfattr ${key} on ${source} failed: ${stderr.trim()}`,
        classify(stderr),
      );
    }
    const [entry] = parseDump(stdout);
    if (entry) await this.write(destination, key, entry[1]);
  }

  async remove(path: string, key: string): Promise<void> {
    const { code, stderr } = await run([
      "setfattr",
      "-x",
      escapeName(key),
      "--",
      path,
    ]);
    if (code === 0) return;
    if (/No such attribute|No data available/i.test(stderr)) return;
    throw new XattrError(
      `setfattr -x ${key} on ${path} failed: ${stderr.trim()}`,
      classify(stderr),
    );
  }
}

/** In-memory backend for tests and for probing behaviour off-Linux. */
export class InMemoryXattrBackend implements XattrBackend {
  readonly entries = new Map<string, Map<string, string>>();

  private bucket(path: string): Map<string, string> {
    const existing = this.entries.get(path);
    if (existing) return existing;
    const created = new Map<string, string>();
    this.entries.set(path, created);
    return created;
  }

  async get(path: string, key: string): Promise<string | null> {
    return this.entries.get(path)?.get(key) ?? null;
  }

  async list(path: string): Promise<Record<string, string>> {
    return Object.fromEntries(this.entries.get(path) ?? []);
  }

  async set(path: string, key: string, value: string): Promise<void> {
    this.bucket(path).set(key, value);
  }

  async remove(path: string, key: string): Promise<void> {
    this.entries.get(path)?.delete(key);
  }

  async copy(source: string, destination: string, key: string): Promise<void> {
    const value = this.entries.get(source)?.get(key);
    if (value !== undefined) this.bucket(destination).set(key, value);
  }
}
