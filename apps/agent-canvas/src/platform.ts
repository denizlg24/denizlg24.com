import { isTauri } from "@tauri-apps/api/core";

/** `https://denizlg24.com/api/admin` unless a dev build points elsewhere. */
export const ADMIN_API_BASE_URL = (
  import.meta.env.VITE_AGENTS_API_BASE_URL || "https://denizlg24.com/api/admin"
).replace(/\/$/, "");
export const SITE_ORIGIN = new URL(ADMIN_API_BASE_URL).origin;

/** Tauri's HTTP plugin inside the app (no CORS), the browser's fetch elsewhere. */
export async function platformFetch(
  input: string,
  init?: RequestInit,
): Promise<Response> {
  if (!isTauri()) return fetch(input, init);
  const { fetch: tauriFetch } = await import("@tauri-apps/plugin-http");
  // plugin-http can release the same body resource twice when a signal fires
  // mid-read (see apps/desktop/lib/platform.ts); callers drop stale results.
  return tauriFetch(input, init ? { ...init, signal: undefined } : undefined);
}

export async function openExternal(url: string): Promise<void> {
  if (!isTauri()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(url);
}

export interface KeyValueStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

/** `plugin-store`'s JSON file in the app's data directory; localStorage outside Tauri. */
export async function loadKeyValueStore(
  filename: string,
): Promise<KeyValueStore> {
  if (isTauri()) {
    const { load } = await import("@tauri-apps/plugin-store");
    const store = await load(filename, { defaults: {}, autoSave: true });
    return {
      get: (key) => store.get(key),
      set: (key, value) => store.set(key, value),
      async delete(key) {
        await store.delete(key);
      },
    };
  }
  const storageKey = `agents:${filename}`;
  const read = (): Record<string, unknown> => {
    try {
      const value: unknown = JSON.parse(
        localStorage.getItem(storageKey) || "{}",
      );
      return typeof value === "object" && value !== null
        ? Object.fromEntries(Object.entries(value))
        : {};
    } catch {
      return {};
    }
  };
  const write = (data: Record<string, unknown>) =>
    localStorage.setItem(storageKey, JSON.stringify(data));
  return {
    async get(key) {
      return read()[key];
    },
    async set(key, value) {
      write({ ...read(), [key]: value });
    },
    async delete(key) {
      const data = read();
      delete data[key];
      write(data);
    },
  };
}
