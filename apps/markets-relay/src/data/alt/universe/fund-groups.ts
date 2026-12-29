import { mapLimit } from "../congress/pool";

export type FundGroup = { category: string | null; family: string | null };
type Field = keyof FundGroup;
const fields: readonly Field[] = ["category", "family"];

export type FundSource = {
  profile: (symbol: string) => Promise<FundGroup>;
  /** Every fund filed under one category or one issuer. */
  screen: (field: Field, name: string) => Promise<string[]>;
};

/**
 * The category and issuer of each fund. Yahoo names them only on a fund's own
 * profile but can screen by them, so one profile usually settles hundreds of
 * funds: the first unsettled one is read, and everything sharing its category
 * or issuer is settled with it. `symbols` go largest first, so that when
 * `maxProfiles` runs out only small funds are left without.
 */
export async function groupFunds(
  symbols: string[],
  { profile, screen }: FundSource,
  maxProfiles: number,
  concurrency = 3,
): Promise<Map<string, FundGroup>> {
  const listed = new Set(symbols);
  const queue = [...listed];
  const groups = new Map<string, FundGroup>();
  const screened = new Set<string>();
  const settle = (symbol: string, field: Field, name: string) => {
    if (!listed.has(symbol)) return;
    const held = groups.get(symbol) ?? { category: null, family: null };
    held[field] ??= name;
    groups.set(symbol, held);
  };
  let left = maxProfiles;
  let at = 0;
  while (at < queue.length && left > 0) {
    const batch: string[] = [];
    while (at < queue.length && batch.length < Math.min(concurrency, left)) {
      const symbol = queue[at++];
      if (!symbol) continue;
      const group = groups.get(symbol);
      if (!(group?.category && group.family)) batch.push(symbol);
    }
    left -= batch.length;
    const profiles = await mapLimit(batch, concurrency, async (symbol) => ({
      symbol,
      group: await profile(symbol),
    }));
    const fresh: { field: Field; name: string }[] = [];
    for (const { symbol, group } of profiles)
      for (const field of fields) {
        const name = group[field];
        if (!name) continue;
        settle(symbol, field, name);
        const key = `${field}:${name}`;
        if (screened.has(key)) continue;
        screened.add(key);
        fresh.push({ field, name });
      }
    await mapLimit(fresh, concurrency, async ({ field, name }) => {
      for (const symbol of await screen(field, name))
        settle(symbol, field, name);
    });
  }
  return groups;
}
