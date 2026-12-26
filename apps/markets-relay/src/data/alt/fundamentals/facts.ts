import type { CompanyFacts, FactEntry } from "../../sec-data";

/** `[start, end, value, fiscal year, fiscal period, form]`; start is null for balance-sheet instants. */
export type FactRow = [
  start: string | null,
  end: string,
  value: number,
  fy: number | null,
  fp: string | null,
  form: string,
];
export type TagFacts = { tag: string; unit: string; rows: FactRow[] };

const TAXONOMIES = ["us-gaap", "ifrs-full", "dei"];
const PREFERRED_UNITS = ["USD", "USD/shares", "shares", "pure"];
/** Tags no alias or metric reads start here; the others keep everything. */
const FIRST_YEAR = "2018";
/** Tags a company stopped reporting this long ago are dropped, unless metrics or aliases read them. */
const LIVE_YEARS = 2;

/** A proxy statement repeats the 10-K's figures later, sometimes in millions tagged as dollars. */
const withoutProxies = (units: Record<string, FactEntry[]>) =>
  Object.fromEntries(
    Object.entries(units).flatMap(([unit, entries]) => {
      const kept = entries.filter((entry) => !/^(?:DEF|PRE)/.test(entry.form));
      return kept.length ? [[unit, kept] as const] : [];
    }),
  );

function pickUnit(units: Record<string, FactEntry[]>) {
  const keys = Object.keys(units);
  const preferred = PREFERRED_UNITS.find((unit) => keys.includes(unit));
  if (preferred) return preferred;
  return keys.reduce<string | undefined>(
    (best, key) =>
      best === undefined ||
      (units[key]?.length ?? 0) > (units[best]?.length ?? 0)
        ? key
        : best,
    undefined,
  );
}

/**
 * One row per reporting period: the latest filing's value (restatements win)
 * under the fiscal year and period of the first filing that reported it.
 */
function rowsOf(entries: FactEntry[], since: string): FactRow[] {
  const byPeriod = new Map<string, { first: FactEntry; latest: FactEntry }>();
  for (const entry of entries) {
    if (!Number.isFinite(entry.val) || entry.end < since) continue;
    const key = `${entry.start ?? ""}|${entry.end}`;
    const seen = byPeriod.get(key);
    if (!seen) byPeriod.set(key, { first: entry, latest: entry });
    else {
      if (entry.filed < seen.first.filed) seen.first = entry;
      if (entry.filed >= seen.latest.filed) seen.latest = entry;
    }
  }
  return [...byPeriod.values()]
    .map(
      ({ first, latest }): FactRow => [
        latest.start ?? null,
        latest.end,
        latest.val,
        first.fy ?? null,
        first.fp ?? null,
        latest.form,
      ],
    )
    .sort(
      (a, b) =>
        a[1].localeCompare(b[1]) || (a[0] ?? "").localeCompare(b[0] ?? ""),
    );
}

/** Every live tag of a company-facts document, compacted. */
export function compactFacts(
  facts: CompanyFacts,
  keep: ReadonlySet<string>,
  now = new Date(),
): TagFacts[] {
  const live = `${now.getUTCFullYear() - LIVE_YEARS}`;
  const out = new Map<string, TagFacts>();
  for (const taxonomy of TAXONOMIES)
    for (const [tag, concept] of Object.entries(facts.facts[taxonomy] ?? {})) {
      if (out.has(tag)) continue;
      const units = withoutProxies(concept.units);
      const unit = pickUnit(units);
      const entries = unit ? units[unit] : undefined;
      if (!unit || !entries) continue;
      const rows = rowsOf(entries, keep.has(tag) ? "" : FIRST_YEAR);
      const last = rows.at(-1);
      if (!last || (last[1] < live && !keep.has(tag))) continue;
      out.set(tag, { tag, unit, rows });
    }
  return [...out.values()];
}

/**
 * Holding companies that took over a listing under a new CIK, whose filings
 * start empty: the old registrant's facts supply the years before.
 */
export const predecessors: Record<string, string> = {
  "2115436": "34088", // ExxonMobil Holdings from Exxon Mobil
  "2134688": "96021", // Sysco Holdings from Sysco
};

/**
 * The former registrant's entries, taking the current one's value where both
 * report a period. They stay, because the first filing names the fiscal period.
 */
function corrected(former: FactEntry[], current: FactEntry[]) {
  const latest = new Map<string, FactEntry>();
  for (const entry of current) {
    const key = `${entry.start ?? ""}|${entry.end}`;
    const seen = latest.get(key);
    if (!seen || entry.filed >= seen.filed) latest.set(key, entry);
  }
  return former.map((entry) => ({
    ...entry,
    val: latest.get(`${entry.start ?? ""}|${entry.end}`)?.val ?? entry.val,
  }));
}

/** Both registrants' filings as one company; the current one keeps its name. */
export function joinFacts(
  current: CompanyFacts,
  former: CompanyFacts,
): CompanyFacts {
  const facts: CompanyFacts["facts"] = { ...former.facts };
  for (const [taxonomy, tags] of Object.entries(current.facts)) {
    const merged = { ...facts[taxonomy] };
    for (const [tag, concept] of Object.entries(tags)) {
      const units = { ...merged[tag]?.units };
      for (const [unit, entries] of Object.entries(concept.units))
        units[unit] = [...corrected(units[unit] ?? [], entries), ...entries];
      merged[tag] = { units };
    }
    facts[taxonomy] = merged;
  }
  return { entityName: current.entityName, facts };
}
