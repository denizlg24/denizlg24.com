/** Expiring keys: exchanged `jti`s and the tokens issued for them. */
export interface GithubTokenStore {
  /** False when the key is already held. */
  setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean>;
  get(key: string): Promise<string | null>;
}

export function memoryGithubTokenStore(
  now: () => number = Date.now,
): GithubTokenStore {
  const entries = new Map<string, { value: string; expiresAt: number }>();
  const live = (key: string) => {
    const entry = entries.get(key);
    if (entry && entry.expiresAt <= now()) {
      entries.delete(key);
      return undefined;
    }
    return entry;
  };
  return {
    async setIfAbsent(key, value, ttlSeconds) {
      if (live(key)) return false;
      entries.set(key, { value, expiresAt: now() + ttlSeconds * 1000 });
      return true;
    },
    async get(key) {
      return live(key)?.value ?? null;
    },
  };
}
