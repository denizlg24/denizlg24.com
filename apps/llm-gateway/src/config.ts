import { DEFAULT_SETTINGS, type Settings } from "@repo/llm-core/contract";
import { apiKeys, models, settings } from "@repo/llm-core/schema";
import { asc, eq } from "drizzle-orm";
import type { Database } from "./db";

export type KeyRow = typeof apiKeys.$inferSelect;
export type ModelRow = typeof models.$inferSelect;

// Under the 5 s the contract allows a revoked key to keep working.
const TTL_MS = 4000;

class Cached<T> {
  private entry: { value: Promise<T>; expires: number } | null = null;

  constructor(private readonly load: () => Promise<T>) {}

  get(): Promise<T> {
    const now = performance.now();
    if (!this.entry || this.entry.expires <= now) {
      const value = this.load();
      const entry = { value, expires: now + TTL_MS };
      this.entry = entry;
      value.catch(() => {
        if (this.entry === entry) this.entry = null;
      });
    }
    return this.entry.value;
  }

  clear(): void {
    this.entry = null;
  }
}

export class ConfigCache {
  private readonly keys = new Map<string, Cached<KeyRow | null>>();
  private readonly modelList: Cached<ModelRow[]>;
  private readonly settingsRow: Cached<Settings>;

  constructor(
    private readonly db: Database,
    onModels: (rows: ModelRow[]) => void,
  ) {
    this.modelList = new Cached(async () => {
      const rows = await db.select().from(models).orderBy(asc(models.id));
      onModels(rows);
      return rows;
    });
    this.settingsRow = new Cached(async () => {
      const [row] = await db.select().from(settings).where(eq(settings.id, 1));
      return row ?? DEFAULT_SETTINGS;
    });
  }

  async keyByHash(hash: string): Promise<KeyRow | null> {
    let cached = this.keys.get(hash);
    if (!cached) {
      cached = new Cached(async () => {
        const [row] = await this.db
          .select()
          .from(apiKeys)
          .where(eq(apiKeys.hash, hash));
        // Unknown hashes are not remembered, or guessing would grow the map.
        if (!row) this.keys.delete(hash);
        return row ?? null;
      });
      this.keys.set(hash, cached);
      cached.get().catch(() => this.keys.delete(hash));
    }
    return cached.get();
  }

  /** Whether this hash has been seen to belong to a key. */
  knows(hash: string): boolean {
    return this.keys.has(hash);
  }

  models(): Promise<ModelRow[]> {
    return this.modelList.get();
  }

  async findModel(name: string): Promise<ModelRow | undefined> {
    const rows = await this.models();
    return (
      rows.find((row) => row.id === name) ??
      rows.find((row) => row.aliases.includes(name))
    );
  }

  settings(): Promise<Settings> {
    return this.settingsRow.get();
  }

  reload(): void {
    // The entries stay, so that `knows` still tells a real key from a guess.
    for (const cached of this.keys.values()) cached.clear();
    this.modelList.clear();
    this.settingsRow.clear();
  }
}

export function keyAllows(key: KeyRow, modelId: string): boolean {
  return key.models.length === 0 || key.models.includes(modelId);
}

export function keyUsable(key: KeyRow): boolean {
  return (
    key.enabled &&
    !key.revokedAt &&
    (!key.expiresAt || key.expiresAt.getTime() > Date.now())
  );
}
