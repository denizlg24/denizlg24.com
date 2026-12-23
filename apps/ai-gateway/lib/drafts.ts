import { type ModelParams, modelParamsSchema } from "@repo/llm-core/contract";
import type { z } from "zod";

const SUFFIX: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9 };

/** `200k`, `1.5M`, `1,000`; empty is null, anything else NaN. */
export function parseNumber(text: string): number | null {
  const value = text.trim().replaceAll(",", "").replaceAll(" ", "");
  if (value === "") return null;
  const match = /^(-?\d*\.?\d+)([kmb])?$/i.exec(value);
  if (!match?.[1]) return Number.NaN;
  const scale = match[2] ? (SUFFIX[match[2].toLowerCase()] ?? 1) : 1;
  return scale === 1 ? Number(match[1]) : Math.round(Number(match[1]) * scale);
}

export function numberText(value: number | null | undefined): string {
  if (value === null || value === undefined) return "";
  if (value >= 1e6 && value % 1e5 === 0) return `${value / 1e6}M`;
  if (value >= 1e4 && value % 1e3 === 0) return `${value / 1e3}k`;
  return String(value);
}

/** The first message for a field, and for anything under it. */
export function issueAt(
  error: z.ZodError | undefined,
  path: string,
): string | null {
  const issue = error?.issues.find((entry) => {
    const at = entry.path.join(".");
    return at === path || at.startsWith(`${path}.`);
  });
  if (!issue) return null;
  // A number that did not parse reads as a type error about NaN.
  return issue.code === "invalid_type" && issue.expected === "number"
    ? "Not a number"
    : issue.message;
}

export const PARAMS = [
  { key: "temperature", label: "Temperature", placeholder: "0 – 2" },
  { key: "top_p", label: "Top P", placeholder: "0 – 1" },
  { key: "top_k", label: "Top K", placeholder: "0 –" },
  { key: "min_p", label: "Min P", placeholder: "0 – 1" },
  { key: "presence_penalty", label: "Presence", placeholder: "-2 – 2" },
  { key: "frequency_penalty", label: "Frequency", placeholder: "-2 – 2" },
  { key: "max_tokens", label: "Max tokens", placeholder: "1 –" },
  { key: "seed", label: "Seed", placeholder: "Random" },
] as const satisfies readonly {
  key: keyof ModelParams;
  label: string;
  placeholder: string;
}[];
export type NumericParam = (typeof PARAMS)[number]["key"];

/** What the parameter inputs hold: text as typed, and a three-way switch. */
export interface ParamsDraft {
  numbers: Record<NumericParam, string>;
  thinking: "default" | "on" | "off";
}

export function paramsDraft(params: ModelParams): ParamsDraft {
  return {
    numbers: {
      temperature: numberText(params.temperature),
      top_p: numberText(params.top_p),
      top_k: numberText(params.top_k),
      min_p: numberText(params.min_p),
      presence_penalty: numberText(params.presence_penalty),
      frequency_penalty: numberText(params.frequency_penalty),
      max_tokens: numberText(params.max_tokens),
      seed: numberText(params.seed),
    },
    thinking:
      params.enable_thinking === undefined
        ? "default"
        : params.enable_thinking
          ? "on"
          : "off",
  };
}

/** NaN stays in, so the schema is what refuses it. */
export function draftParams(draft: ParamsDraft): ModelParams {
  const params: ModelParams = {};
  for (const { key } of PARAMS) {
    const value = parseNumber(draft.numbers[key]);
    if (value !== null) params[key] = value;
  }
  if (draft.thinking !== "default")
    params.enable_thinking = draft.thinking === "on";
  return params;
}

export function paramIssue(
  draft: ParamsDraft,
  key: NumericParam,
): string | null {
  const parsed = modelParamsSchema.safeParse(draftParams(draft));
  return parsed.success ? null : issueAt(parsed.error, key);
}

export function paramsSummary(params: ModelParams): string {
  return Object.entries(params)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key} ${String(value)}`)
    .join(" · ");
}
