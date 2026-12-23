import type { Scorer } from "@repo/llm-core/contract";

export const SCORER_LABEL: Record<Scorer["kind"], string> = {
  exact: "Exact match",
  contains: "Contains expected",
  regex: "Matches regex",
  json_valid: "Valid JSON",
  json_equals: "Equal JSON",
  max_latency: "Under a duration",
  judge: "Judge",
};

export function newScorer(kind: Scorer["kind"], judge: string): Scorer {
  switch (kind) {
    case "exact":
    case "contains":
      return { kind, ignoreCase: true };
    case "regex":
      return { kind, pattern: "" };
    case "max_latency":
      return { kind, ms: 5000 };
    case "judge":
      return { kind, criteria: "", modelId: judge };
    default:
      return { kind };
  }
}

export function scorerText(scorer: Scorer): string {
  switch (scorer.kind) {
    case "exact":
    case "contains":
      return `${SCORER_LABEL[scorer.kind]}${scorer.ignoreCase ? "" : ", case-sensitive"}`;
    case "regex":
      return `/${scorer.pattern}/`;
    case "max_latency":
      return `Under ${scorer.ms / 1000} s`;
    case "judge":
      return `${scorer.criteria} (${scorer.modelId})`;
    default:
      return SCORER_LABEL[scorer.kind];
  }
}

/** Every score name of some runs, in the order their scorers were set, the judge's last. */
export function scoreNames(
  records: readonly Record<string, number>[],
): string[] {
  return [...new Set(records.flatMap((record) => Object.keys(record)))].sort(
    (a, b) => Number(a.startsWith("judge")) - Number(b.startsWith("judge")),
  );
}

export function meanScore(scores: Record<string, number>): number | null {
  const values = Object.values(scores);
  return values.length === 0
    ? null
    : values.reduce((total, value) => total + value, 0) / values.length;
}
