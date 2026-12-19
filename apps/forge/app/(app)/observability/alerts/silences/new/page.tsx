"use client";

import {
  ConsolePage,
  ConsoleSection,
  ConsoleTitle,
  EmptyLine,
  LABEL_CLASS,
} from "@repo/console/page";
import { useNow } from "@repo/console/use-now";
import {
  OBSERVABILITY_MAX_SILENCE_DAYS,
  type ObservabilityMatcher,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { BellOff, Loader2, Plus, X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Dot } from "@/components/marks";
import {
  isNotConfigured,
  LabelChips,
  NotConfigured,
  Segmented,
} from "@/components/observability";
import { SuggestInput } from "@/components/suggest-input";
import { api, errorMessage } from "@/lib/api";
import {
  alertSeverity,
  formatSpan,
  isFiring,
  MATCHER_OPERATORS,
  type MatcherOperator,
  matcherIssues,
  matcherOperator,
  operatorFlags,
  parseMatcher,
  presetEnd,
  SILENCE_PRESETS,
  type SilencePreset,
  silenceMatches,
  toLocalInput,
} from "@/lib/observability";
import {
  ALL,
  alertsQuery,
  labelValuesKey,
  promLabelsQuery,
  promLabelValuesQuery,
  silencesQuery,
} from "@/lib/queries";
import { useQuery } from "@/lib/query";

interface Row {
  id: number;
  name: string;
  operator: MatcherOperator;
  value: string;
}

type Duration = SilencePreset | "until";

const INPUT =
  "h-8 rounded-md border border-border bg-surface/40 px-2.5 text-[13px] text-accent-strong outline-none transition-colors focus:border-ring/50 dark:bg-surface/30";

function toMatcher(row: Row): ObservabilityMatcher {
  return {
    name: row.name.trim(),
    value: row.value,
    ...operatorFlags(row.operator),
  };
}

function MatcherRow({
  row,
  names,
  alertValues,
  nameIssue,
  valueIssue,
  onChange,
  onRemove,
}: {
  row: Row;
  names: readonly string[];
  alertValues: readonly string[];
  nameIssue: string | null;
  valueIssue: string | null;
  onChange: (row: Row) => void;
  onRemove: (() => void) | null;
}) {
  const valid = /^[A-Za-z_][A-Za-z0-9_]*$/.test(row.name);
  const values = useQuery(
    promLabelValuesQuery,
    valid ? labelValuesKey(row.name, null) : null,
  );
  const options = [...new Set([...alertValues, ...(values.data?.names ?? [])])];
  return (
    <li className="flex flex-col gap-1">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:grid-cols-[minmax(0,14rem)_auto_minmax(0,1fr)_auto]">
        <SuggestInput
          label="Label"
          value={row.name}
          options={names}
          invalid={nameIssue !== null}
          onChange={(name) => onChange({ ...row, name })}
        />
        <div className="sm:order-none">
          <Segmented
            label="Operator"
            value={row.operator}
            options={MATCHER_OPERATORS.map((operator) => ({
              value: operator,
              label: operator,
            }))}
            onChange={(operator) => onChange({ ...row, operator })}
          />
        </div>
        <SuggestInput
          label="Value"
          value={row.value}
          options={options}
          invalid={valueIssue !== null}
          onChange={(value) => onChange({ ...row, value })}
          className="col-span-1"
        />
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Remove matcher"
          disabled={onRemove === null}
          onClick={() => onRemove?.()}
        >
          <X />
        </Button>
      </div>
      {nameIssue || valueIssue ? (
        <p className="text-[11px] text-status-critical">
          {[nameIssue, valueIssue].filter(Boolean).join(" · ")}
        </p>
      ) : null}
    </li>
  );
}

function NewSilence() {
  const params = useSearchParams();
  const router = useRouter();
  const now = useNow(30_000);
  const alerts = useQuery(alertsQuery, ALL, { intervalMs: 15_000 });
  const labels = useQuery(promLabelsQuery, ALL);
  const alertList = alerts.data?.alerts ?? [];

  const [rows, setRows] = useState<Row[]>(() => {
    const parsed = params
      .getAll("m")
      .map(parseMatcher)
      .filter((matcher) => matcher !== null);
    return parsed.map((matcher, index) => ({
      id: index,
      name: matcher.name,
      operator: matcherOperator(matcher),
      value: matcher.value,
    }));
  });
  const [seeded, setSeeded] = useState(rows.length > 0);
  const [nextId, setNextId] = useState(rows.length + 1);
  const [duration, setDuration] = useState<Duration>("4h");
  const [until, setUntil] = useState(() =>
    toLocalInput(Date.now() + 86_400_000),
  );
  const [comment, setComment] = useState(() => {
    const given = params.get("comment");
    if (given !== null) return given;
    const name = rows.find(
      (row) => row.name === "alertname" && row.operator === "=",
    )?.value;
    if (name) return `${name} acknowledged`;
    return rows.length > 0 ? "Maintenance" : "";
  });
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  // With no matchers in the link, start from the first firing alert's name.
  const firstFiring = alertList.find(isFiring) ?? alertList[0];
  if (!seeded && alerts.data) {
    setSeeded(true);
    const name = firstFiring?.name;
    setRows([{ id: 0, name: "alertname", operator: "=", value: name ?? "" }]);
    if (!comment) setComment(name ? `${name} acknowledged` : "Maintenance");
  }

  if (isNotConfigured(alerts)) {
    return (
      <ConsolePage width="narrow" className="gap-6">
        <ConsoleTitle
          title="New silence"
          crumbs={[
            { href: "/observability/alerts", label: "Alerts" },
            { href: "/observability/alerts/silences", label: "Silences" },
          ]}
        />
        <NotConfigured service="Alertmanager" message={alerts.error} />
      </ConsolePage>
    );
  }

  const matchers = rows.map(toMatcher);
  const issues = matcherIssues(matchers);
  const listIssue = issues.find((issue) => issue.index === -1) ?? null;
  const endsAt =
    duration === "until" ? Date.parse(until) : presetEnd(duration, now);
  const endIssue = Number.isNaN(endsAt)
    ? "Pick an end"
    : endsAt <= now
      ? "Ends in the past"
      : endsAt - now > OBSERVABILITY_MAX_SILENCE_DAYS * 86_400_000
        ? `At most ${OBSERVABILITY_MAX_SILENCE_DAYS} days`
        : null;
  const commentIssue = comment.trim() ? null : "Comment required";
  const valid = issues.length === 0 && !endIssue && !commentIssue;
  const covered =
    issues.length === 0
      ? alertList.filter((alert) => silenceMatches(matchers, alert.labels))
      : [];
  const names = [
    ...new Set([
      ...alertList.flatMap((alert) => Object.keys(alert.labels)),
      ...(labels.data?.names ?? []).filter((name) => name !== "__name__"),
    ]),
  ];

  const update = (id: number, next: Row) =>
    setRows((current) => current.map((row) => (row.id === id ? next : row)));

  const submit = async () => {
    if (!valid || saving) return;
    setSaving(true);
    setFailure(null);
    try {
      await api.observability.createSilence({
        matchers,
        endsAt: new Date(endsAt).toISOString(),
        comment: comment.trim(),
      });
      await Promise.all([
        silencesQuery.load(ALL, true),
        alertsQuery.load(ALL, true),
      ]);
      router.push("/observability/alerts/silences");
    } catch (error) {
      setFailure(errorMessage(error));
      setSaving(false);
    }
  };

  return (
    <ConsolePage width="narrow" className="gap-8">
      <ConsoleTitle
        title="New silence"
        crumbs={[
          { href: "/observability/alerts", label: "Alerts" },
          { href: "/observability/alerts/silences", label: "Silences" },
        ]}
        mark={<BellOff className="size-5" />}
        meta={
          <span>
            {endIssue
              ? "—"
              : `${formatSpan(endsAt - now)} · until ${new Date(endsAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`}
          </span>
        }
      />

      <form
        className="flex flex-col gap-8"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <ConsoleSection
          label="Matchers"
          count={rows.length}
          actions={
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => {
                setRows((current) => [
                  ...current,
                  { id: nextId, name: "", operator: "=", value: "" },
                ]);
                setNextId((value) => value + 1);
              }}
            >
              <Plus />
              Add
            </Button>
          }
        >
          <ul className="flex flex-col gap-2">
            {rows.map((row, index) => (
              <MatcherRow
                key={row.id}
                row={row}
                names={names}
                alertValues={[
                  ...new Set(
                    alertList
                      .map((alert) => alert.labels[row.name])
                      .filter((value) => value !== undefined),
                  ),
                ]}
                nameIssue={
                  issues.find(
                    (issue) => issue.index === index && issue.field === "name",
                  )?.message ?? null
                }
                valueIssue={
                  issues.find(
                    (issue) => issue.index === index && issue.field === "value",
                  )?.message ?? null
                }
                onChange={(next) => update(row.id, next)}
                onRemove={
                  rows.length > 1
                    ? () =>
                        setRows((current) =>
                          current.filter((entry) => entry.id !== row.id),
                        )
                    : null
                }
              />
            ))}
          </ul>
          {listIssue ? (
            <p className="text-[11px] text-status-critical">
              {listIssue.message}
            </p>
          ) : null}
        </ConsoleSection>

        <div className="grid gap-8 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <span className={LABEL_CLASS}>Duration</span>
            <div className="flex flex-wrap items-center gap-2">
              <Segmented
                label="Duration"
                value={duration}
                options={[
                  ...SILENCE_PRESETS.map((preset) => ({
                    value: preset.value,
                    label: preset.label,
                  })),
                  { value: "until" as const, label: "Until" },
                ]}
                onChange={setDuration}
              />
              {duration === "until" ? (
                <input
                  type="datetime-local"
                  aria-label="Ends at"
                  value={until}
                  min={toLocalInput(now)}
                  onChange={(event) => setUntil(event.target.value)}
                  className={cn(
                    INPUT,
                    "font-mono",
                    endIssue && "border-status-critical/50",
                  )}
                />
              ) : null}
            </div>
            {endIssue ? (
              <p className="text-[11px] text-status-critical">{endIssue}</p>
            ) : null}
          </div>
          <label className="flex flex-col gap-2">
            <span className={LABEL_CLASS}>Comment</span>
            <input
              value={comment}
              onChange={(event) => setComment(event.target.value)}
              maxLength={1_024}
              className={cn(INPUT, commentIssue && "border-status-critical/50")}
            />
            {commentIssue ? (
              <p className="text-[11px] text-status-critical">{commentIssue}</p>
            ) : null}
          </label>
        </div>

        <ConsoleSection label="Matching alerts" count={covered.length}>
          {covered.length === 0 ? (
            <EmptyLine label="No current alerts match" />
          ) : (
            <ul className="flex flex-col divide-y divide-border/60">
              {covered.map((alert) => (
                <li
                  key={alert.fingerprint}
                  className="flex min-h-9 items-start gap-2.5 py-1.5"
                >
                  <Dot
                    tone={
                      alert.state !== "active"
                        ? "muted"
                        : alertSeverity(alert) === "critical"
                          ? "critical"
                          : "warning"
                    }
                    className="mt-1.5"
                  />
                  <span className="flex min-w-0 flex-col gap-1">
                    <span className="text-[13px] font-medium text-accent-strong">
                      {alert.name}
                      {alert.state === "suppressed" ? (
                        <span className="ml-2 text-xs font-normal text-muted-foreground">
                          already silenced
                        </span>
                      ) : null}
                    </span>
                    <LabelChips labels={alert.labels} omit={["alertname"]} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </ConsoleSection>

        {failure ? (
          <p role="alert" className="font-mono text-xs text-status-critical">
            {failure}
          </p>
        ) : null}

        <div className="flex items-center justify-end gap-2 border-t pt-4">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => router.back()}
          >
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={!valid || saving}>
            {saving ? <Loader2 className="animate-spin" /> : <BellOff />}
            Silence
          </Button>
        </div>
      </form>
    </ConsolePage>
  );
}

export default function NewSilencePage() {
  return (
    <Suspense>
      <NewSilence />
    </Suspense>
  );
}
