import type {
  PropertyDiff,
  WhatIfChange,
  WhatIfResult,
} from "@repo/schemas/platform";
import { cell } from "../output";

const SYMBOLS: Record<WhatIfChange["change"], string> = {
  create: "+",
  modify: "~",
  delete: "-",
  noChange: "=",
};

export function relativeId(id: string): string {
  return id.replace(/^\/resourceGroups\/[^/]+\/providers\/[^/]+\//, "");
}

export function hasChanges(result: WhatIfResult): boolean {
  return result.changes.some((change) => change.change !== "noChange");
}

function diffLine(diff: PropertyDiff): string {
  switch (diff.kind) {
    case "add":
      return `    + ${diff.path}: ${cell(diff.after)}`;
    case "remove":
      return `    - ${diff.path}: ${cell(diff.before)}`;
    case "change":
      return `    ~ ${diff.path}: ${cell(diff.before)} -> ${cell(diff.after)}`;
  }
}

export function summaryLine(summary: WhatIfResult["summary"]): string {
  return [
    `${summary.create} create`,
    `${summary.modify} modify`,
    `${summary.delete} delete`,
    `${summary.noChange} unchanged`,
    ...(summary.blocked > 0 ? [`${summary.blocked} blocked`] : []),
  ].join(", ");
}

export function whatIfText(
  result: WhatIfResult,
  showUnchanged = false,
): string {
  const lines: string[] = [];
  for (const change of result.changes) {
    if (change.change === "noChange" && !showUnchanged) continue;
    const flags = [
      change.execution === "async" ? "async" : null,
      change.confirmationRequired ? "confirm" : null,
    ].filter((flag) => flag !== null);
    lines.push(
      `${SYMBOLS[change.change]} ${relativeId(change.resourceId)}${
        flags.length > 0 ? ` [${flags.join(",")}]` : ""
      }`,
    );
    for (const diff of change.diffs) lines.push(diffLine(diff));
    for (const warning of change.warnings ?? []) {
      lines.push(`    ? ${warning}`);
    }
    if (change.blockedBy) {
      lines.push(`    ! ${change.blockedBy.code}: ${change.blockedBy.message}`);
    }
  }
  lines.push(summaryLine(result.summary));
  return lines.join("\n");
}
