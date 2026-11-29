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
