import { mapLimit } from "../congress/pool";

export type Harvested<T> = Record<string, { at: number; value: T | null }>;

/**
 * Fills a map one fund at a time, for figures a source gives only per fund. A
 * run reads at most `limit`: those never read first, in the order given, then
 * the oldest past `maxAgeMs`. A failure leaves the previous answer and is
 * tried again next run. After `giveUpAfter` failures in a row it tries the end of
 * the queue: if that fails too, the source is down and the run ends. Otherwise
 * a block of bad symbols at the front would end every run. `save` is called as it goes, so a restart loses little.
 */
export async function harvest<T>({
  symbols,
  held,
  read,
  save,
  maxAgeMs,
  limit,
  concurrency = 3,
  saveEvery = 200,
  giveUpAfter = 25,
  now = Date.now,
}: {
  symbols: string[];
  held: Harvested<T>;
  /** Null when the source has nothing for this symbol, which is an answer. */
  read: (symbol: string) => Promise<T | null>;
  save: (entries: Harvested<T>) => Promise<unknown>;
  maxAgeMs: number;
  limit: number;
  concurrency?: number;
  saveEvery?: number;
  giveUpAfter?: number;
  now?: () => number;
}): Promise<{ read: number; failed: number; left: number }> {
  const wanted = [...new Set(symbols)];
  const entries: Harvested<T> = {};
  for (const symbol of wanted) {
    const entry = held[symbol];
    if (entry) entries[symbol] = entry;
  }
  const started = now();
  const due = wanted
    .filter((symbol) => {
      const entry = entries[symbol];
      return !entry || started - entry.at >= maxAgeMs;
    })
    .sort((a, b) => (entries[a]?.at ?? 0) - (entries[b]?.at ?? 0));
  const batch = due.slice(0, limit);
  let done = 0;
  let failed = 0;
  let inARow = 0;
  let saved = 0;
  const chunk = concurrency * 5;
  while (batch.length) {
    const doubted = inARow >= giveUpAfter;
    const before = done;
    await mapLimit(
      doubted ? batch.splice(-chunk) : batch.splice(0, chunk),
      concurrency,
      async (symbol) => {
        try {
          entries[symbol] = { value: await read(symbol), at: now() };
          done++;
          inARow = 0;
        } catch {
          failed++;
          inARow++;
        }
      },
    );
    if (doubted) {
      if (done === before) break;
      inARow = 0;
    }
    if (done - saved >= saveEvery) {
      await save(entries);
      saved = done;
    }
  }
  if (done > saved) await save(entries);
  return { read: done, failed, left: due.length - done };
}
