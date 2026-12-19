"use client";

import { Combobox } from "@repo/console/combobox";
import { InlineEdit } from "@repo/console/inline-edit";
import { Facts } from "@repo/console/page";
import { ChoiceGroup } from "@repo/console/settings";
import {
  ACTIVITY_SEVERITIES,
  ALERT_AGGREGATES,
  ALERT_COMPARISONS,
  ALERT_RULE_UNITS,
  type AlertRuleCreate,
  alertRuleCreateSchema,
  COMPARISON_LABELS,
  type MetricCatalogEntry,
} from "@repo/schemas/cloud";
import { ChevronDown } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  formatMetricValue,
  formatSeconds,
  parseSeconds,
  parseThreshold,
  secondsInput,
  thresholdInput,
} from "@/lib/alerts";

type RuleKey = keyof AlertRuleCreate;

/** The schema's message for `key` once the patch applies, or null. */
function issueFor(
  draft: AlertRuleCreate,
  patch: Partial<AlertRuleCreate>,
  key: RuleKey,
): string | null {
  const parsed = alertRuleCreateSchema.safeParse({ ...draft, ...patch });
  if (parsed.success) return null;
  return (
    parsed.error.issues.find((issue) => issue.path[0] === key)?.message ?? null
  );
}

function MetricPicker({
  series,
  catalog,
  onPick,
}: {
  series: string;
  catalog: readonly MetricCatalogEntry[];
  onPick: (entry: MetricCatalogEntry) => void;
}) {
  const entry = catalog.find((candidate) => candidate.name === series);
  const options = [
    ...catalog.map((candidate) => ({
      value: candidate.name,
      label: candidate.label,
      group: candidate.group,
      keywords: [candidate.name],
      hint:
        candidate.lastValue === null
          ? undefined
          : formatMetricValue(candidate.lastValue, candidate.unit),
    })),
    ...(series && !entry
      ? [{ value: series, label: series, hint: "no samples" }]
      : []),
  ];
  return (
    <Combobox
      options={options}
      value={series ? [series] : []}
      onChange={([next]) => {
        const picked = catalog.find((candidate) => candidate.name === next);
        if (picked) onPick(picked);
      }}
      placeholder="Search metrics"
      emptyLabel="No sampled metric matches"
      contentClassName="w-96"
      trigger={
        <button
          type="button"
          className="-mx-1.5 flex min-h-7 max-w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-left text-[13px] text-accent-strong transition-colors hover:bg-surface"
        >
          {series && !entry ? (
            <span className="truncate font-mono text-xs">{series}</span>
          ) : series ? (
            <span className="flex min-w-0 flex-col py-0.5">
              <span className="truncate">{entry?.label ?? series}</span>
              <span className="truncate font-mono text-[11px] text-muted-foreground">
                {series}
                {entry?.lastValue !== null && entry?.lastValue !== undefined
                  ? ` · now ${formatMetricValue(entry.lastValue, entry.unit)}`
                  : ""}
              </span>
            </span>
          ) : (
            <span className="text-muted-foreground">Choose a metric</span>
          )}
          <ChevronDown className="size-3 shrink-0 opacity-60" />
        </button>
      }
    />
  );
}

/**
 * A rule's fields as label/value rows, each edited in place and checked
 * against the API's create schema as it is typed. `onCommit` receives only
 * the changed fields; the caller merges them into the full rule.
 */
export function RuleFields({
  draft,
  catalog,
  onCommit,
  trailing = [],
}: {
  draft: AlertRuleCreate;
  catalog: readonly MetricCatalogEntry[];
  onCommit: (patch: Partial<AlertRuleCreate>) => Promise<void>;
  trailing?: readonly { label: string; value: ReactNode }[];
}) {
  const [pending, setPending] = useState(false);
  const choose = (patch: Partial<AlertRuleCreate>) => {
    setPending(true);
    void onCommit(patch)
      .catch(() => {})
      .finally(() => setPending(false));
  };
  const seconds =
    (key: "windowSeconds" | "forSeconds") =>
    (text: string): string | null => {
      const value = parseSeconds(text);
      if (value === null) return "A duration like 90s, 5m or 1h";
      return issueFor(draft, { [key]: value }, key);
    };

  return (
    <Facts
      items={[
        {
          label: "Name",
          value: (
            <InlineEdit
              label="Name"
              value={draft.name}
              validate={(text) =>
                issueFor(draft, { name: text.trim() }, "name")
              }
              onCommit={(text) => onCommit({ name: text.trim() })}
            />
          ),
        },
        {
          label: "Description",
          value: (
            <InlineEdit
              label="Description"
              value={draft.description ?? ""}
              display={
                draft.description ? (
                  <span className="whitespace-normal">{draft.description}</span>
                ) : undefined
              }
              validate={(text) =>
                issueFor(
                  draft,
                  { description: text.trim() || null },
                  "description",
                )
              }
              onCommit={(text) =>
                onCommit({ description: text.trim() || null })
              }
            />
          ),
        },
        {
          label: "Metric",
          value: (
            <MetricPicker
              series={draft.series}
              catalog={catalog}
              onPick={(entry) =>
                choose({ series: entry.name, unit: entry.unit })
              }
            />
          ),
        },
        {
          label: "Condition",
          value: (
            <div className="flex flex-wrap items-center gap-2 py-0.5">
              <ChoiceGroup
                name="aggregate"
                label="Aggregate"
                value={draft.aggregate}
                disabled={pending}
                options={ALERT_AGGREGATES.map((aggregate) => ({
                  value: aggregate,
                  label: aggregate,
                }))}
                onChange={(aggregate) => choose({ aggregate })}
              />
              <ChoiceGroup
                name="comparison"
                label="Comparison"
                value={draft.comparison}
                disabled={pending}
                options={ALERT_COMPARISONS.map((comparison) => ({
                  value: comparison,
                  label: (
                    <span className="font-mono">
                      {COMPARISON_LABELS[comparison]}
                    </span>
                  ),
                }))}
                onChange={(comparison) => choose({ comparison })}
              />
            </div>
          ),
        },
        {
          label: "Threshold",
          value: (
            <InlineEdit
              label="Threshold"
              value={thresholdInput(draft.threshold, draft.unit)}
              mono
              display={formatMetricValue(draft.threshold, draft.unit)}
              validate={(text) =>
                parseThreshold(text, draft.unit) === null
                  ? draft.unit === "bytes" || draft.unit === "bytes_per_second"
                    ? "A size like 1MB"
                    : draft.unit === "seconds"
                      ? "A duration like 15m"
                      : "A number"
                  : null
              }
              onCommit={(text) => {
                const threshold = parseThreshold(text, draft.unit);
                return threshold === null
                  ? Promise.reject(new Error("Invalid threshold"))
                  : onCommit({ threshold });
              }}
            />
          ),
        },
        {
          label: "Window",
          value: (
            <InlineEdit
              label="Window"
              value={secondsInput(draft.windowSeconds)}
              mono
              display={`${formatSeconds(draft.windowSeconds)} of samples`}
              validate={seconds("windowSeconds")}
              onCommit={(text) =>
                onCommit({ windowSeconds: parseSeconds(text) ?? 0 })
              }
            />
          ),
        },
        {
          label: "Hold for",
          value: (
            <InlineEdit
              label="Hold for"
              value={secondsInput(draft.forSeconds)}
              mono
              display={
                draft.forSeconds === 0
                  ? "fires at once"
                  : formatSeconds(draft.forSeconds)
              }
              validate={seconds("forSeconds")}
              onCommit={(text) =>
                onCommit({ forSeconds: parseSeconds(text) ?? 0 })
              }
            />
          ),
        },
        {
          label: "Severity",
          value: (
            <ChoiceGroup
              name="severity"
              label="Severity"
              value={draft.severity}
              disabled={pending}
              options={ACTIVITY_SEVERITIES.map((severity) => ({
                value: severity,
                label: severity,
              }))}
              onChange={(severity) => choose({ severity })}
            />
          ),
        },
        {
          label: "Cooldown",
          value: (
            <InlineEdit
              label="Cooldown in minutes"
              value={String(draft.cooldownMinutes)}
              inputMode="numeric"
              display={
                draft.cooldownMinutes === 0
                  ? "none"
                  : formatSeconds(draft.cooldownMinutes * 60)
              }
              validate={(text) =>
                /^\d+$/.test(text.trim())
                  ? issueFor(
                      draft,
                      { cooldownMinutes: Number(text) },
                      "cooldownMinutes",
                    )
                  : "Whole minutes"
              }
              onCommit={(text) =>
                onCommit({ cooldownMinutes: Number(text.trim()) })
              }
            />
          ),
        },
        {
          label: "Unit",
          value: (
            <Combobox
              options={ALERT_RULE_UNITS.map((unit) => ({
                value: unit,
                label: unit.replaceAll("_", " "),
              }))}
              value={[draft.unit]}
              onChange={([unit]) => {
                const next = ALERT_RULE_UNITS.find((entry) => entry === unit);
                if (next && next !== draft.unit) choose({ unit: next });
              }}
              placeholder="Unit"
              trigger={
                <button
                  type="button"
                  className="-mx-1.5 inline-flex min-h-7 items-center gap-1.5 rounded-md px-1.5 text-[13px] text-accent-strong transition-colors hover:bg-surface"
                >
                  {draft.unit.replaceAll("_", " ")}
                  <ChevronDown className="size-3 opacity-60" />
                </button>
              }
            />
          ),
        },
        ...trailing,
      ]}
    />
  );
}
