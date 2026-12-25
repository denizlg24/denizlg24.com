/** Whether anyone has the app open, so idle printers are left to sleep. */
const WATCHED_MS = 60_000;
const shared = globalThis as typeof globalThis & { printWatchedAt?: number };

export function markWatched(): void {
  shared.printWatchedAt = Date.now();
}

export function isWatched(): boolean {
  return Date.now() - (shared.printWatchedAt ?? 0) < WATCHED_MS;
}
