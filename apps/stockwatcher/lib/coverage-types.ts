import { z } from "zod";
import { type SecurityFunction, securityFunctions } from "./terminal";

/** Per function: true when the ticker has data, false when every source failed or came back empty. */
export type Coverage = Partial<Record<SecurityFunction, boolean>>;

const at = (value: unknown, path: string) =>
  path
    .split(".")
    .reduce<unknown>(
      (current, key) =>
        typeof current === "object" && current !== null
          ? Object.entries(current).find(([name]) => name === key)?.[1]
          : undefined,
      value,
    );

/** True when any of the named lists (dotted paths) in a payload holds a row. */
export const hasRows = (value: unknown, fields: readonly string[]) =>
  fields.some((field) => {
    const list = at(value, field);
    return Array.isArray(list) && list.length > 0;
  });

export const coverageSchema = z
  .record(z.string(), z.boolean())
  .transform((raw) => {
    const out: Coverage = {};
    for (const { code } of securityFunctions) {
      const value = raw[code];
      if (value !== undefined) out[code] = value;
    }
    return out;
  });

/** What is known so far; `complete` once every probe has settled. */
export const coverageAnswerSchema = z.object({
  coverage: coverageSchema,
  complete: z.boolean(),
});
export type CoverageAnswer = z.infer<typeof coverageAnswerSchema>;

const always: readonly SecurityFunction[] = ["GP", "DES", "RELS"];
const company: readonly SecurityFunction[] = [
  "FA",
  "ANR",
  "ERN",
  "HDS",
  "CN",
  "VOLU",
];
const usListed: readonly SecurityFunction[] = [
  "INST",
  "SI",
  "DARK",
  "OMON",
  "IVOL",
];

/**
 * What a ticker almost certainly has, read off its form, for the moment
 * before anything is known about it. Deliberately short: a panel that turns
 * out to exist appears, but one shown and then taken away is a misclick.
 */
export function predictCoverage(symbol: string): readonly SecurityFunction[] {
  if (symbol.startsWith("^")) return [...always, "CN"];
  if (/=[FX]$|-(USD|EUR|USDT)$/.test(symbol)) return [...always, "CN", "VOLU"];
  if (symbol.includes(".")) return [...always, ...company];
  return [...always, ...company, ...usListed];
}

/**
 * The functions to show. Known answers decide; where a source has not
 * answered, or is down, the prediction does.
 */
export function visibleFunctions(
  symbol: string | undefined,
  answer: CoverageAnswer | undefined,
  active: SecurityFunction,
): SecurityFunction[] {
  if (!symbol) return securityFunctions.map((item) => item.code);
  const predicted = predictCoverage(symbol);
  return securityFunctions
    .map((item) => item.code)
    .filter((code) => {
      if (code === active || always.includes(code)) return true;
      return answer?.coverage[code] ?? predicted.includes(code);
    });
}
