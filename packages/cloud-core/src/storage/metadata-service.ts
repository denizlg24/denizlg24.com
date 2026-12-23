import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
  type ChecksumState,
  METADATA_SCHEMA_VERSION,
  PROTECTED_XATTR_KEYS,
  type ProtectedMetadata,
  protectedMetadataHash,
} from "./metadata";

import {
  isReservedSegment,
  NamespaceResolveError,
  type ResolvedEntry,
  resolveNamespacePath,
} from "./metadata-resolve";
import { type XattrBackend, XattrError } from "./xattr";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type MetadataFailure =
  | "INVALID_PATH"
  | "SYMLINK"
  | "ESCAPE"
  | "NOT_FOUND"
  | "UNSUPPORTED_TYPE"
  | "NO_IDENTITY"
  | "MALFORMED_IDENTITY"
  | "IDENTITY_CONFLICT"
  | "ID_MISMATCH";

export class MetadataServiceError extends Error {
  constructor(
    message: string,
    readonly code: MetadataFailure,
  ) {
    super(message);
    this.name = "MetadataServiceError";
  }
}

export interface NamespaceListingProblem {
  code: MetadataFailure;
  relativePath: string;
}

export interface NamespaceListing {
  entries: NamespaceEntry[];
  problems: NamespaceListingProblem[];
}

export interface NamespaceEntry extends ResolvedEntry {
  metadata: ProtectedMetadata;
  protectedXattrHash: string;
  relativePath: string;
}

function requireUuid(
  value: string | null,
  label: string,
  path: string,
): string {
  if (!value) {
    throw new MetadataServiceError(
      `${label} is absent on ${path}`,
      "NO_IDENTITY",
    );
  }
  if (!UUID.test(value)) {
    throw new MetadataServiceError(
      `${label} is malformed on ${path}`,
      "MALFORMED_IDENTITY",
    );
  }
  return value;
}

/** What Samba stores a client's named streams as. */
const STREAM_XATTR_PREFIX = "user.DosStream.";

const STREAM_STASH_LIMIT_BYTES = 1024 ** 3;
/** What one block of a stash entry costs on disk. */
const STASH_BLOCK_BYTES = 4096;

/** Beside the stash rather than in it, which holds streams and nothing else. */
const stashManifest = (directory: string) => `${directory}.jsonl`;

/** A record that cannot be read still stands for a block on disk. */
function recordedBytes(line: string): number {
  try {
    const record: unknown = JSON.parse(line);
    return typeof record === "object" &&
      record !== null &&
      "bytes" in record &&
      typeof record.bytes === "number"
      ? record.bytes
      : STASH_BLOCK_BYTES;
  } catch {
    return STASH_BLOCK_BYTES;
  }
}

async function stashSize(directory: string): Promise<number> {
  const manifest = await readFile(stashManifest(directory), "utf8").catch(
    (error: unknown) => {
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return "";
      }
      throw error;
    },
  );
  return manifest
    .split("\n")
    .filter((line) => line !== "")
    .reduce((total, line) => total + recordedBytes(line), 0);
}

/**
 * The privileged half of the namespace: the only component that reads or
 * writes protected metadata.
 *
 * It runs as root on the host against the merged mount. The API reaches it
 * over a unix socket and never touches xattrs itself — which is what lets the
 * unprivileged API identity verify an entry's identity without being able to
 * forge one.
 */
export class NamespaceMetadataService {
  /** Charged size of the stash, read from disk on first use. */
  #stashedBytes: number | null = null;
  /** Stashing runs one at a time, or parallel writes would share the last room. */
  #stashing: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly root: string,
    private readonly xattr: XattrBackend,
    /** Where client streams that crowd out identity are moved to. */
    private readonly streamStash?: string,
    private readonly streamStashLimit = STREAM_STASH_LIMIT_BYTES,
  ) {}

  /**
   * Writes a protected attribute, making room if the entry has none.
   *
   * ext4 gives a file about one block for all its attributes, and SMB clients
   * can fill it with named streams. Identity has to win, or the file never
   * reaches the web; the displaced stream is kept rather than discarded.
   */
  private async setProtected(
    path: string,
    key: string,
    value: string,
  ): Promise<void> {
    for (;;) {
      try {
        await this.xattr.set(path, key, value);
        return;
      } catch (error) {
        if (!(error instanceof XattrError) || error.code !== "NO_SPACE") {
          throw error;
        }
        if (!(await this.stashLargestStream(path))) throw error;
      }
    }
  }

  private stashLargestStream(path: string): Promise<boolean> {
    const result = this.#stashing.then(() => this.moveLargestStream(path));
    this.#stashing = result.catch(() => undefined);
    return result;
  }

  private async moveLargestStream(path: string): Promise<boolean> {
    if (!this.streamStash || !this.xattr.copy) return false;
    let largest: { key: string; length: number } | null = null;
    for (const [key, value] of Object.entries(await this.xattr.list(path))) {
      if (!key.startsWith(STREAM_XATTR_PREFIX)) continue;
      const length = Buffer.byteLength(value);
      if (!largest || length > largest.length) {
        largest = { key, length };
      }
    }
    if (!largest) return false;
    await mkdir(this.streamStash, { mode: 0o700, recursive: true });
    const bytes =
      Math.ceil(largest.length / STASH_BLOCK_BYTES) * STASH_BLOCK_BYTES;
    const held = this.#stashedBytes ?? (await stashSize(this.streamStash));
    this.#stashedBytes = held;
    if (held + bytes > this.streamStashLimit) {
      console.warn(
        JSON.stringify({
          event: "client-stream-stash-full",
          path,
          stream: largest.key,
        }),
      );
      return false;
    }
    const stashed = join(this.streamStash, crypto.randomUUID());
    await writeFile(stashed, "", { flag: "wx", mode: 0o600 });
    await this.xattr.copy(path, stashed, largest.key);
    await appendFile(
      stashManifest(this.streamStash),
      `${JSON.stringify({
        bytes,
        path,
        stream: largest.key,
        stashed,
        stashedAt: new Date().toISOString(),
      })}\n`,
      { mode: 0o600 },
    );
    await this.xattr.remove(path, largest.key);
    this.#stashedBytes = held + bytes;
    console.warn(
      JSON.stringify({
        event: "client-stream-stashed",
        path,
        stashed,
        stream: largest.key,
      }),
    );
    return true;
  }

  private async readMetadata(
    entry: ResolvedEntry,
    relativePath: string,
  ): Promise<NamespaceEntry> {
    const values = await this.xattr.list(entry.absolutePath);
    const id = requireUuid(
      values[PROTECTED_XATTR_KEYS.id] ?? null,
      "id",
      relativePath,
    );
    const createdAt = values[PROTECTED_XATTR_KEYS.createdAt];
    if (!createdAt) {
      throw new MetadataServiceError(
        `created_at is absent on ${relativePath}`,
        "NO_IDENTITY",
      );
    }
    if (
      values[PROTECTED_XATTR_KEYS.schemaVersion] !== METADATA_SCHEMA_VERSION
    ) {
      throw new MetadataServiceError(
        `Unexpected metadata schema on ${relativePath}`,
        "MALFORMED_IDENTITY",
      );
    }
    const rawOwner = values[PROTECTED_XATTR_KEYS.ownerId] ?? null;
    const scope = values[PROTECTED_XATTR_KEYS.scope];
    if (!rawOwner && scope !== "shared") {
      throw new MetadataServiceError(
        `Only the shared root may omit an owner: ${relativePath}`,
        "MALFORMED_IDENTITY",
      );
    }
    const ownerId = rawOwner
      ? requireUuid(rawOwner, "owner_id", relativePath)
      : null;

    const metadata: ProtectedMetadata = {
      createdAt,
      id,
      ownerId,
      ...(ownerId ? {} : { scope: "shared" as const }),
    };
    if (entry.kind === "file") {
      const checksum = values[PROTECTED_XATTR_KEYS.checksum];
      const state = values[PROTECTED_XATTR_KEYS.checksumState] as
        | ChecksumState
        | undefined;
      if (checksum) metadata.checksum = checksum;
      metadata.checksumState = state ?? "pending";
      const mimeType = values[PROTECTED_XATTR_KEYS.mimeType];
      if (mimeType) metadata.mimeType = mimeType;
    }

    return {
      ...entry,
      metadata,
      // A file whose checksum is still pending has no stable protected hash to
      // report; callers must treat it as unverified rather than cache it.
      protectedXattrHash:
        entry.kind === "file" && metadata.checksumState !== "verified"
          ? ""
          : protectedMetadataHash(metadata, entry.kind),
      relativePath,
    };
  }

  async stat(relativePath: string): Promise<NamespaceEntry> {
    const entry = await resolveNamespacePath(this.root, relativePath);
    return this.readMetadata(entry, relativePath);
  }

  /**
   * Kind, size and mtime without reading identity.
   *
   * `stat` throws for exactly the entries adoption exists to fix, so the one
   * thing that needs an unstamped entry's timestamps cannot use it.
   */
  observe(relativePath: string): Promise<ResolvedEntry> {
    return resolveNamespacePath(this.root, relativePath);
  }

  /**
   * The raw id xattr, or null when the entry carries none.
   *
   * Distinguishes "no identity at all" from "identity present but unreadable"
   * without the interpretation `stat` layers on top: adoption may fill the
   * first and must never touch the second.
   */
  async readIdentityId(relativePath: string): Promise<string | null> {
    const entry = await resolveNamespacePath(this.root, relativePath);
    return this.xattr.get(entry.absolutePath, PROTECTED_XATTR_KEYS.id);
  }

  /**
   * Lists a folder's children with their identity, from the one component that
   * can see both.
   *
   * The API can `readdir` the broker mount but cannot read xattrs there, so a
   * split listing would have to correlate names to IDs across two views and
   * would be wrong the moment anything moved between them.
   *
   * An unreadable child is reported as a problem rather than thrown, because
   * one broken entry must not make a whole folder unlistable — but it is also
   * never silently omitted, since a caller that cannot distinguish "absent"
   * from "unreadable" will eventually treat one as the other.
   */
  async list(relativePath: string): Promise<NamespaceListing> {
    const folder = await resolveNamespacePath(this.root, relativePath);
    if (folder.kind !== "folder") {
      throw new MetadataServiceError(
        `${relativePath} is not a folder`,
        "UNSUPPORTED_TYPE",
      );
    }
    const names = await readdir(folder.absolutePath);
    const entries: NamespaceEntry[] = [];
    const problems: NamespaceListingProblem[] = [];

    for (const name of names.sort()) {
      if (isReservedSegment(name)) continue;
      const childPath =
        relativePath === "/" || relativePath === ""
          ? name
          : `${relativePath.replace(/\/+$/, "")}/${name}`;
      try {
        entries.push(await this.stat(childPath));
      } catch (error) {
        problems.push({
          code:
            error instanceof MetadataServiceError ||
            error instanceof NamespaceResolveError
              ? error.code
              : "NO_IDENTITY",
          relativePath: childPath,
        });
      }
    }
    return { entries, problems };
  }

  /**
   * Confirms the entry at `relativePath` still carries `expectedId` before its
   * bytes are served.
   *
   * The ADR forbids a path-only check because a rename between lookup and open
   * serves the wrong file. This narrows that window but does not close it: the
   * caller must hold the opened handle across the check, so the identity it
   * verifies belongs to the entry it is about to stream.
   */
  async verify(
    relativePath: string,
    expectedId: string,
  ): Promise<NamespaceEntry> {
    const entry = await this.stat(relativePath);
    if (entry.metadata.id !== expectedId) {
      throw new MetadataServiceError(
        `Entry at ${relativePath} is ${entry.metadata.id}, not ${expectedId}`,
        "ID_MISMATCH",
      );
    }
    return entry;
  }

  /**
   * Stamps identity onto a newly published entry.
   *
   * Idempotent for the same ID so a retried create converges. A different ID
   * already present is a conflict, never an overwrite: that is either an SMB
   * copy that inherited metadata or a genuine collision, and both need repair
   * rather than a silent reassignment.
   */
  async assign(
    relativePath: string,
    metadata: ProtectedMetadata,
  ): Promise<NamespaceEntry> {
    if (!UUID.test(metadata.id)) {
      throw new MetadataServiceError(
        `Refusing to assign malformed id ${metadata.id}`,
        "MALFORMED_IDENTITY",
      );
    }
    const entry = await resolveNamespacePath(this.root, relativePath);
    const existing = await this.xattr.get(
      entry.absolutePath,
      PROTECTED_XATTR_KEYS.id,
    );
    if (existing && existing !== metadata.id) {
      throw new MetadataServiceError(
        `${relativePath} already carries ${existing}`,
        "IDENTITY_CONFLICT",
      );
    }

    try {
      await this.writeIdentity(entry, metadata);
    } catch (error) {
      // An id without the rest reads as a conflict to every retry, for good.
      if (!existing) {
        await this.xattr.remove(entry.absolutePath, PROTECTED_XATTR_KEYS.id);
      }
      throw error;
    }

    return this.readMetadata(entry, relativePath);
  }

  private async writeIdentity(
    entry: ResolvedEntry,
    metadata: ProtectedMetadata,
  ): Promise<void> {
    await this.setProtected(
      entry.absolutePath,
      PROTECTED_XATTR_KEYS.id,
      metadata.id,
    );
    await this.setProtected(
      entry.absolutePath,
      PROTECTED_XATTR_KEYS.createdAt,
      metadata.createdAt,
    );
    await this.setProtected(
      entry.absolutePath,
      PROTECTED_XATTR_KEYS.schemaVersion,
      METADATA_SCHEMA_VERSION,
    );
    if (metadata.ownerId) {
      await this.setProtected(
        entry.absolutePath,
        PROTECTED_XATTR_KEYS.ownerId,
        metadata.ownerId,
      );
      await this.xattr.remove(entry.absolutePath, PROTECTED_XATTR_KEYS.scope);
    } else {
      await this.setProtected(
        entry.absolutePath,
        PROTECTED_XATTR_KEYS.scope,
        "shared",
      );
      await this.xattr.remove(entry.absolutePath, PROTECTED_XATTR_KEYS.ownerId);
    }

    if (entry.kind === "file") {
      // An SMB write invalidates the checksum immediately; the projector
      // recomputes it. Reporting `pending` is what stops a stale ETag or share
      // response from being served against new bytes.
      const state: ChecksumState = metadata.checksum
        ? (metadata.checksumState ?? "verified")
        : "pending";
      await this.setProtected(
        entry.absolutePath,
        PROTECTED_XATTR_KEYS.checksumState,
        state,
      );
      if (metadata.checksum) {
        await this.setProtected(
          entry.absolutePath,
          PROTECTED_XATTR_KEYS.checksum,
          metadata.checksum.toLowerCase(),
        );
      }
      if (metadata.mimeType) {
        await this.setProtected(
          entry.absolutePath,
          PROTECTED_XATTR_KEYS.mimeType,
          metadata.mimeType,
        );
      }
    }
  }

  /** Records a recomputed checksum, moving the entry back to `verified`. */
  async recordChecksum(
    relativePath: string,
    checksum: string,
  ): Promise<NamespaceEntry> {
    const entry = await resolveNamespacePath(this.root, relativePath);
    if (entry.kind !== "file") {
      throw new MetadataServiceError(
        `${relativePath} is not a file`,
        "UNSUPPORTED_TYPE",
      );
    }
    await this.setProtected(
      entry.absolutePath,
      PROTECTED_XATTR_KEYS.checksum,
      checksum.toLowerCase(),
    );
    await this.setProtected(
      entry.absolutePath,
      PROTECTED_XATTR_KEYS.checksumState,
      "verified",
    );
    return this.readMetadata(entry, relativePath);
  }
}

export { NamespaceResolveError };
