import { createHash } from "node:crypto";
import { renameSync } from "node:fs";
import {
  mkdir,
  open,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";

const CACHE_VERSION = "1";
const VERSION_FILE = "VERSION";
const DATA_DIR = "data";
const TEMP_DIR = "tmp";
const EVICT_TARGET_RATIO = 0.8;
const COPY_CHUNK_BYTES = 1024 * 1024;
const MAX_CONCURRENT_FILLS = 4;
const MAX_ADMISSION_ENTRIES = 50_000;
const ADMISSION_PRUNE_TO = 40_000;
const TOUCH_INTERVAL_MS = 60_000;
const ERROR_LOG_INTERVAL_MS = 60_000;
const ENTRY_FILE = /^([0-9a-f]{64})\.([0-9a-f]{32}(?:-\d{1,5})?)\.(\d+)\.bin$/;
const CACHEABLE_ETAG = /^[0-9a-f]{32}(?:-\d{1,5})?$/;
const MD5_ETAG = /^[0-9a-f]{32}$/;

export interface S3ReadCacheConfig {
  dir: string;
  /** High-water mark: crossing it evicts down to 80% of this. */
  maxBytes: number;
  /** Objects above this size are never admitted. */
  maxObjectBytes: number;
  /** A second GET inside this window admits the object. */
  admissionWindowMs: number;
}

export type S3ReadCacheErrorOperation =
  | "init"
  | "fill"
  | "verify"
  | "read"
  | "evict";

export type S3ReadCacheTier = "cache" | "pool";

export interface S3ReadCacheStats {
  enabled: boolean;
  hits: number;
  misses: number;
  servedBytes: Record<S3ReadCacheTier, number>;
  fills: number;
  filledBytes: number;
  evictions: number;
  evictedBytes: number;
  errors: Record<S3ReadCacheErrorOperation, number>;
  currentBytes: number;
  entries: number;
  maxBytes: number;
}

interface Entry {
  id: string;
  objectHash: string;
  etag: string;
  size: number;
  path: string;
  touchedDiskAt: number;
}

interface InFlightFill {
  objectHash: string;
  cancelled: boolean;
}

export interface S3ReadCacheFillSource {
  bucket: string;
  key: string;
  etag: string;
  size: number;
  path: string;
  /** The etag currently published for the object, or null when it is gone. */
  currentEtag: () => Promise<string | null>;
}

function objectHashOf(bucket: string, key: string): string {
  return createHash("sha256").update(`${bucket}\0${key}`).digest("hex");
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

export class S3ReadCache {
  private readonly entries = new Map<string, Entry>();
  private readonly byObject = new Map<string, Set<string>>();
  private readonly admission = new Map<string, number>();
  private readonly fills = new Map<string, InFlightFill>();
  private enabled = false;
  private currentBytes = 0;
  private lastErrorLogAt = 0;
  private readonly counters = {
    hits: 0,
    misses: 0,
    fills: 0,
    filledBytes: 0,
    evictions: 0,
    evictedBytes: 0,
  };
  private readonly served: Record<S3ReadCacheTier, number> = {
    cache: 0,
    pool: 0,
  };
  private readonly errors: Record<S3ReadCacheErrorOperation, number> = {
    init: 0,
    fill: 0,
    verify: 0,
    read: 0,
    evict: 0,
  };

  constructor(private readonly config: S3ReadCacheConfig) {}

  /**
   * Never throws. A directory that cannot be prepared leaves the cache
   * disabled, and every request is then served from the pool.
   */
  async initialize(): Promise<void> {
    try {
      await mkdir(this.config.dir, { recursive: true });
      const versionPath = join(this.config.dir, VERSION_FILE);
      const existing = await readFile(versionPath, "utf8").catch(() => null);
      if (existing?.trim() !== CACHE_VERSION) {
        await rm(join(this.config.dir, DATA_DIR), {
          recursive: true,
          force: true,
        });
      }
      await rm(join(this.config.dir, TEMP_DIR), {
        recursive: true,
        force: true,
      });
      await Promise.all([
        mkdir(join(this.config.dir, DATA_DIR), { recursive: true }),
        mkdir(join(this.config.dir, TEMP_DIR), { recursive: true }),
      ]);
      await writeFile(versionPath, `${CACHE_VERSION}\n`);
      await this.rebuildIndex();
      this.enabled = true;
    } catch (error) {
      this.enabled = false;
      this.recordError("init", error);
    }
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  /** Whether an object of this size and etag may ever live in the cache. */
  isEligible(size: number, etag: string): boolean {
    return (
      this.enabled &&
      size > 0 &&
      size <= this.config.maxObjectBytes &&
      size <= this.config.maxBytes * EVICT_TARGET_RATIO &&
      CACHEABLE_ETAG.test(etag)
    );
  }

  /**
   * The cache file for this exact object version, or null. A file whose size
   * no longer matches (or that vanished) is dropped so the caller refetches
   * from the pool.
   */
  async lookup(
    bucket: string,
    key: string,
    etag: string,
    size: number,
  ): Promise<string | null> {
    if (!this.enabled) return null;
    const id = `${objectHashOf(bucket, key)}.${etag}`;
    const entry = this.entries.get(id);
    if (!entry) return null;
    if (entry.size !== size) {
      void this.drop(entry);
      return null;
    }
    try {
      const info = await stat(entry.path);
      if (info.size !== entry.size) {
        this.errors.verify += 1;
        void this.drop(entry);
        return null;
      }
    } catch (error) {
      if (!isMissing(error)) this.recordError("read", error);
      void this.drop(entry);
      return null;
    }
    if (this.entries.get(id) !== entry) return null;
    this.entries.delete(id);
    this.entries.set(id, entry);
    this.touchOnDisk(entry);
    return entry.path;
  }

  /**
   * Admission: true on the second sighting of this object version inside the
   * window, false on the first (which is recorded) or while a fill is running.
   */
  shouldFill(bucket: string, key: string, etag: string): boolean {
    if (!this.enabled) return false;
    const id = `${objectHashOf(bucket, key)}.${etag}`;
    if (this.entries.has(id) || this.fills.has(id)) return false;
    const now = Date.now();
    const seen = this.admission.get(id);
    if (seen !== undefined && now - seen <= this.config.admissionWindowMs) {
      this.admission.delete(id);
      return true;
    }
    this.admission.delete(id);
    this.admission.set(id, now);
    if (this.admission.size > MAX_ADMISSION_ENTRIES) {
      for (const stale of this.admission.keys()) {
        if (this.admission.size <= ADMISSION_PRUNE_TO) break;
        this.admission.delete(stale);
      }
    }
    return false;
  }

  recordHit(): void {
    this.counters.hits += 1;
  }

  recordMiss(): void {
    this.counters.misses += 1;
  }

  recordServed(tier: S3ReadCacheTier, bytes: number): void {
    this.served[tier] += bytes;
  }

  /**
   * Copies the pool file into the cache in the background and publishes it
   * only if the bytes match the etag. Never rejects.
   */
  fill(source: S3ReadCacheFillSource): void {
    if (!this.enabled) return;
    const objectHash = objectHashOf(source.bucket, source.key);
    const id = `${objectHash}.${source.etag}`;
    if (this.fills.has(id) || this.entries.has(id)) return;
    if (this.fills.size >= MAX_CONCURRENT_FILLS) return;
    const flight: InFlightFill = { objectHash, cancelled: false };
    this.fills.set(id, flight);
    void this.runFill(id, flight, source)
      .catch((error: unknown) => this.recordError("fill", error))
      .finally(() => this.fills.delete(id));
  }

  /** Drops every cached version of the object and abandons running fills. */
  invalidate(bucket: string, key: string): void {
    if (!this.enabled) return;
    const objectHash = objectHashOf(bucket, key);
    for (const flight of this.fills.values()) {
      if (flight.objectHash === objectHash) flight.cancelled = true;
    }
    for (const id of this.admission.keys()) {
      if (id.startsWith(objectHash)) this.admission.delete(id);
    }
    const ids = this.byObject.get(objectHash);
    if (!ids) return;
    for (const id of [...ids]) {
      const entry = this.entries.get(id);
      if (entry) void this.drop(entry);
    }
  }

  stats(): S3ReadCacheStats {
    return {
      enabled: this.enabled,
      ...this.counters,
      servedBytes: { ...this.served },
      errors: { ...this.errors },
      currentBytes: this.currentBytes,
      entries: this.entries.size,
      maxBytes: this.config.maxBytes,
    };
  }

  private async runFill(
    id: string,
    flight: InFlightFill,
    source: S3ReadCacheFillSource,
  ): Promise<void> {
    const temporary = join(
      this.config.dir,
      TEMP_DIR,
      `${crypto.randomUUID()}.fill`,
    );
    const input = await open(source.path, "r");
    try {
      const inputInfo = await input.stat();
      if (inputInfo.size !== source.size) return;
      const output = await open(temporary, "wx");
      const digest = createHash("md5");
      try {
        const buffer = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
        let copied = 0;
        while (copied < source.size) {
          const { bytesRead } = await input.read(
            buffer,
            0,
            buffer.length,
            null,
          );
          if (bytesRead === 0) break;
          digest.update(buffer.subarray(0, bytesRead));
          let written = 0;
          while (written < bytesRead) {
            const result = await output.write(
              buffer,
              written,
              bytesRead - written,
            );
            written += result.bytesWritten;
          }
          copied += bytesRead;
        }
        if (copied !== source.size) {
          this.errors.verify += 1;
          await rm(temporary, { force: true });
          return;
        }
        await output.sync();
      } finally {
        await output.close();
      }
      if (MD5_ETAG.test(source.etag) && digest.digest("hex") !== source.etag) {
        this.errors.verify += 1;
        await rm(temporary, { force: true });
        return;
      }
      await mkdir(
        dirname(this.pathFor(flight.objectHash, source.etag, source.size)),
        { recursive: true },
      );
      const [currentEtag, pathInfo] = await Promise.all([
        source.currentEtag(),
        stat(source.path).catch(() => null),
      ]);
      if (
        flight.cancelled ||
        currentEtag !== source.etag ||
        pathInfo === null ||
        pathInfo.ino !== inputInfo.ino
      ) {
        await rm(temporary, { force: true });
        return;
      }
      this.publish(id, flight, source, temporary);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    } finally {
      await input.close();
    }
  }

  /** Synchronous so a concurrent invalidate cannot interleave with it. */
  private publish(
    id: string,
    flight: InFlightFill,
    source: S3ReadCacheFillSource,
    temporary: string,
  ): void {
    if (flight.cancelled) {
      void rm(temporary, { force: true });
      return;
    }
    const finalPath = this.pathFor(flight.objectHash, source.etag, source.size);
    try {
      renameSync(temporary, finalPath);
    } catch (error) {
      void rm(temporary, { force: true });
      throw error;
    }
    this.add({
      id,
      objectHash: flight.objectHash,
      etag: source.etag,
      size: source.size,
      path: finalPath,
      touchedDiskAt: Date.now(),
    });
    this.counters.fills += 1;
    this.counters.filledBytes += source.size;
    void this.evictIfOverBudget();
  }

  private pathFor(objectHash: string, etag: string, size: number): string {
    return join(
      this.config.dir,
      DATA_DIR,
      objectHash.slice(0, 2),
      `${objectHash}.${etag}.${size}.bin`,
    );
  }

  private add(entry: Entry): void {
    this.entries.set(entry.id, entry);
    let ids = this.byObject.get(entry.objectHash);
    if (!ids) {
      ids = new Set();
      this.byObject.set(entry.objectHash, ids);
    }
    ids.add(entry.id);
    this.currentBytes += entry.size;
  }

  private drop(entry: Entry): Promise<void> {
    if (this.entries.get(entry.id) !== entry) return Promise.resolve();
    this.entries.delete(entry.id);
    const ids = this.byObject.get(entry.objectHash);
    ids?.delete(entry.id);
    if (ids?.size === 0) this.byObject.delete(entry.objectHash);
    this.currentBytes -= entry.size;
    return rm(entry.path, { force: true }).catch((error: unknown) =>
      this.recordError("evict", error),
    );
  }

  private evictIfOverBudget(): Promise<void> {
    if (this.currentBytes <= this.config.maxBytes) return Promise.resolve();
    const target = Math.floor(this.config.maxBytes * EVICT_TARGET_RATIO);
    const removals: Promise<void>[] = [];
    for (const entry of [...this.entries.values()]) {
      if (this.currentBytes <= target) break;
      this.counters.evictions += 1;
      this.counters.evictedBytes += entry.size;
      removals.push(this.drop(entry));
    }
    return Promise.all(removals).then(() => undefined);
  }

  private touchOnDisk(entry: Entry): void {
    const now = Date.now();
    if (now - entry.touchedDiskAt < TOUCH_INTERVAL_MS) return;
    entry.touchedDiskAt = now;
    const date = new Date(now);
    void utimes(entry.path, date, date).catch(() => undefined);
  }

  private async rebuildIndex(): Promise<void> {
    const root = join(this.config.dir, DATA_DIR);
    const found: Array<{ entry: Entry; mtimeMs: number }> = [];
    for (const shard of await readdir(root)) {
      const shardDir = join(root, shard);
      const names = await readdir(shardDir).catch(() => null);
      if (names === null) {
        await rm(shardDir, { force: true });
        continue;
      }
      for (const name of names) {
        const path = join(shardDir, name);
        const match = ENTRY_FILE.exec(name);
        const objectHash = match?.[1];
        const etag = match?.[2];
        const size = Number(match?.[3]);
        if (!objectHash || !etag || !match || !objectHash.startsWith(shard)) {
          await rm(path, { force: true });
          continue;
        }
        const info = await stat(path).catch(() => null);
        if (info === null || info.size !== size) {
          if (info !== null) this.errors.verify += 1;
          await rm(path, { force: true });
          continue;
        }
        found.push({
          entry: {
            id: `${objectHash}.${etag}`,
            objectHash,
            etag,
            size,
            path,
            touchedDiskAt: info.mtimeMs,
          },
          mtimeMs: info.mtimeMs,
        });
      }
    }
    found.sort((left, right) => left.mtimeMs - right.mtimeMs);
    for (const { entry } of found) this.add(entry);
    if (this.currentBytes > this.config.maxBytes) {
      await this.evictIfOverBudget();
    }
  }

  private recordError(
    operation: S3ReadCacheErrorOperation,
    error: unknown,
  ): void {
    this.errors[operation] += 1;
    const now = Date.now();
    if (now - this.lastErrorLogAt < ERROR_LOG_INTERVAL_MS) return;
    this.lastErrorLogAt = now;
    console.warn(
      `S3 read cache ${operation} failed; serving from the pool`,
      error,
    );
  }
}

export function renderS3ReadCacheMetrics(cache: S3ReadCache): string[] {
  const stats = cache.stats();
  const lines = [
    "# HELP s3_read_cache_enabled Whether the S3 read cache is active.",
    "# TYPE s3_read_cache_enabled gauge",
    `s3_read_cache_enabled ${stats.enabled ? 1 : 0}`,
    "# HELP s3_read_cache_hits_total Object GETs served from the cache.",
    "# TYPE s3_read_cache_hits_total counter",
    `s3_read_cache_hits_total ${stats.hits}`,
    "# HELP s3_read_cache_misses_total Cache-eligible object GETs served from the pool.",
    "# TYPE s3_read_cache_misses_total counter",
    `s3_read_cache_misses_total ${stats.misses}`,
    "# HELP s3_read_cache_served_bytes_total Object body bytes served, by tier.",
    "# TYPE s3_read_cache_served_bytes_total counter",
    `s3_read_cache_served_bytes_total{tier="cache"} ${stats.servedBytes.cache}`,
    `s3_read_cache_served_bytes_total{tier="pool"} ${stats.servedBytes.pool}`,
    "# HELP s3_read_cache_fills_total Objects copied into the cache.",
    "# TYPE s3_read_cache_fills_total counter",
    `s3_read_cache_fills_total ${stats.fills}`,
    "# HELP s3_read_cache_filled_bytes_total Bytes copied into the cache.",
    "# TYPE s3_read_cache_filled_bytes_total counter",
    `s3_read_cache_filled_bytes_total ${stats.filledBytes}`,
    "# HELP s3_read_cache_evictions_total Entries evicted for budget.",
    "# TYPE s3_read_cache_evictions_total counter",
    `s3_read_cache_evictions_total ${stats.evictions}`,
    "# HELP s3_read_cache_evicted_bytes_total Bytes evicted for budget.",
    "# TYPE s3_read_cache_evicted_bytes_total counter",
    `s3_read_cache_evicted_bytes_total ${stats.evictedBytes}`,
    "# HELP s3_read_cache_errors_total Cache failures that fell back to the pool.",
    "# TYPE s3_read_cache_errors_total counter",
  ];
  for (const [operation, count] of Object.entries(stats.errors)) {
    lines.push(`s3_read_cache_errors_total{operation="${operation}"} ${count}`);
  }
  lines.push(
    "# HELP s3_read_cache_bytes Bytes currently cached.",
    "# TYPE s3_read_cache_bytes gauge",
    `s3_read_cache_bytes ${stats.currentBytes}`,
    "# HELP s3_read_cache_entries Objects currently cached.",
    "# TYPE s3_read_cache_entries gauge",
    `s3_read_cache_entries ${stats.entries}`,
    "# HELP s3_read_cache_max_bytes Configured high-water mark.",
    "# TYPE s3_read_cache_max_bytes gauge",
    `s3_read_cache_max_bytes ${stats.maxBytes}`,
  );
  return lines;
}
