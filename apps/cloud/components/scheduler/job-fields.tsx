"use client";

import {
  dstWarnings,
  nextCronRuns,
  parseCron,
  parseResourceId,
  parseSettingValue,
  type Resource,
  SCHEDULER_CONCURRENCY,
  SCHEDULER_DEFAULT_SLOT,
  SCHEDULER_JOB_METHODS,
  SCHEDULER_MAX_RETRY_ATTEMPTS,
  SCHEDULER_NEXT_RUNS,
} from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { Switch } from "@repo/ui/switch";
import { cn } from "@repo/ui/utils";
import { AlertTriangle, Plus, X } from "lucide-react";
import type { ReactNode } from "react";
import type { ComboboxOption } from "@/components/console/combobox";
import { SuggestInput } from "@/components/console/suggest-input";
import { useNow } from "@/components/console/use-now";
import { ChoiceInput, INPUT, TextInput } from "@/components/create/controls";
import { frameworkOf, ResourceMark } from "@/components/marks";
import { RefChip } from "@/components/resource/settings-editor";
import { useReferenceCatalog } from "@/components/resource/use-catalog";
import { completeWhole } from "@/lib/console/complete";
import { shortAge } from "@/lib/console/format";
import {
  DEFAULT_METHOD,
  headerRow,
  type JobDraft,
  type JobIssues,
  type TargetKind,
} from "@/lib/console/job-model";
import { topLevelId } from "@/lib/console/kinds";
import { completeVaultReference } from "@/lib/console/reference-complete";
import { describeCron, formatFire, timeZones } from "@/lib/console/schedule";
import { resolveReferences } from "@/lib/console/settings-model";
import { groupContentsQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";

export type RowComponent = (props: {
  label: string;
  htmlFor?: string;
  issue?: string | null;
  note?: ReactNode;
  children: ReactNode;
}) => ReactNode;

export interface JobFieldProps {
  draft: JobDraft;
  onChange: (patch: Partial<JobDraft>) => void;
  issues: JobIssues;
  group: string;
  row: RowComponent;
  disabled?: boolean;
}

const CRON_PRESETS = [
  "*/5 * * * *",
  "*/15 * * * *",
  "0 * * * *",
  "0 */6 * * *",
  "0 3 * * *",
  "0 9 * * 1-5",
  "0 0 * * 0",
  "0 0 1 * *",
];

const MINUTE = 60_000;

/** The group's sites and each site's slot names, for the target pickers. */
export function useGroupSites(group: string) {
  const contents = useQuery(groupContentsQuery, group || null);
  const sites = (contents.data?.resources ?? []).filter(
    (resource) => resource.type === "Deniz.Web/sites",
  );
  const slots = new Map<string, string[]>();
  for (const slot of contents.data?.slots ?? []) {
    const site = topLevelId(slot.id);
    const name = parseResourceId(slot.id)?.names.at(-1);
    if (!site || !name) continue;
    slots.set(site, [...(slots.get(site) ?? []), name]);
  }
  return {
    sites,
    slotsOf: (site: Resource | undefined) =>
      site ? (slots.get(site.id) ?? []) : [],
    loading: contents.loading,
  };
}

/** The next fire times in the job's zone, live as the expression is typed. */
export function NextFires({
  expression,
  timeZone,
  count = SCHEDULER_NEXT_RUNS,
  className,
}: {
  expression: string;
  timeZone: string;
  count?: number;
  className?: string;
}) {
  const now = useNow(MINUTE);
  const fires = nextCronRuns(expression, timeZone, new Date(now), count);
  if (fires.length === 0) {
    return <p className={cn("text-xs text-muted-foreground", className)}>—</p>;
  }
  return (
    <ol className={cn("flex max-w-xs flex-col", className)}>
      {fires.map((fire) => (
        <li
          key={fire.toISOString()}
          className="grid h-6 grid-cols-[minmax(0,1fr)_4rem] items-center gap-x-3 font-mono text-xs tabular-nums"
        >
          <time dateTime={fire.toISOString()} className="text-accent-strong">
            {formatFire(fire, timeZone)}
          </time>
          <span className="text-right font-sans text-muted-foreground">
            {shortAge(fire.toISOString(), now)}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** DST notes as one line: the first, then how many more. */
export function DstLine({ warnings }: { warnings: readonly string[] }) {
  const [first] = warnings;
  if (!first) return null;
  return (
    <p
      title={warnings.join("\n")}
      className="flex min-w-0 items-start gap-1.5 text-xs text-status-warning"
    >
      <AlertTriangle aria-hidden className="mt-0.5 size-3 shrink-0" />
      <span className="min-w-0">
        {first}
        {warnings.length > 1 ? (
          <span className="text-muted-foreground"> +{warnings.length - 1}</span>
        ) : null}
      </span>
    </p>
  );
}

export function useDstWarnings(expression: string, timeZone: string) {
  const now = useNow(60 * MINUTE);
  return dstWarnings(expression, timeZone, new Date(now));
}

export function ScheduleFields({
  draft,
  onChange,
  issues,
  row: Row,
  disabled,
  firesClassName,
}: JobFieldProps & { firesClassName?: string }) {
  const parsed = parseCron(draft.expression);
  const words = describeCron(draft.expression);
  const warnings = useDstWarnings(draft.expression, draft.timeZone);
  const zones = timeZones(draft.timeZone);
  return (
    <>
      <Row
        label="Cron"
        htmlFor="job-expression"
        issue={parsed.ok ? (issues.expression ?? null) : parsed.error}
      >
        <SuggestInput
          id="job-expression"
          value={draft.expression}
          onValueChange={(expression) => onChange({ expression })}
          complete={(text) =>
            completeWhole(
              text,
              CRON_PRESETS.map((value) => ({
                value,
                detail: describeCron(value) ?? undefined,
              })),
            )
          }
          openOnFocus
          disabled={disabled}
          invalid={!parsed.ok}
          placeholder="m h dom mon dow"
          className="h-8 px-2.5 font-mono text-xs"
        />
        {words ? (
          <p className="text-[13px] text-accent-strong">{words}</p>
        ) : null}
      </Row>
      <Row label="Time zone" htmlFor="job-zone" issue={issues.timeZone}>
        <SuggestInput
          id="job-zone"
          value={draft.timeZone}
          onValueChange={(timeZone) => onChange({ timeZone })}
          complete={(text) =>
            completeWhole(
              text,
              zones.map((value) => ({ value })),
            )
          }
          openOnFocus
          disabled={disabled}
          invalid={Boolean(issues.timeZone)}
          placeholder="Europe/Lisbon"
          className="h-8 px-2.5 font-mono text-xs"
        />
      </Row>
      <div className={firesClassName}>
        <Row label="Next">
          <NextFires
            expression={draft.expression}
            timeZone={draft.timeZone}
            className="pt-1"
          />
          <DstLine warnings={warnings} />
        </Row>
      </div>
      <Row label="Enabled" htmlFor="job-enabled">
        <div className="flex h-8 items-center">
          <Switch
            id="job-enabled"
            checked={draft.enabled}
            disabled={disabled}
            onCheckedChange={(enabled) => onChange({ enabled })}
          />
        </div>
      </Row>
    </>
  );
}

const KIND_LABEL: Record<TargetKind, string> = {
  site: "Site",
  url: "URL",
  exec: "Exec",
};

function KindSwitch({
  value,
  onChange,
  disabled,
}: {
  value: TargetKind;
  onChange: (kind: TargetKind) => void;
  disabled?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Target kind"
      className="inline-flex h-8 w-fit items-stretch rounded-md border border-border"
    >
      {(["site", "url", "exec"] as const).map((kind) => (
        <button
          key={kind}
          type="button"
          role="radio"
          aria-checked={value === kind}
          disabled={disabled}
          onClick={() => onChange(kind)}
          className={cn(
            "border-l border-border px-3 text-[13px] transition-colors first:border-l-0 focus-visible:bg-surface focus-visible:outline-none",
            value === kind
              ? "bg-surface font-medium text-accent-strong"
              : "text-muted-foreground hover:text-accent-strong",
          )}
        >
          {KIND_LABEL[kind]}
        </button>
      ))}
    </div>
  );
}

const METHOD_OPTIONS: ComboboxOption[] = SCHEDULER_JOB_METHODS.map(
  (method) => ({ value: method, label: method }),
);

function HeadersEditor({
  draft,
  onChange,
  issues,
  group,
  disabled,
}: Omit<JobFieldProps, "row">) {
  const { catalog, targets } = useReferenceCatalog(group);
  const update = (key: string, patch: { name?: string; raw?: string }) =>
    onChange({
      headers: draft.headers.map((row) =>
        row.key === key ? { ...row, ...patch } : row,
      ),
    });
  return (
    <div className="flex flex-col gap-1.5">
      {draft.headers.length > 0 ? (
        <ul className="flex flex-col divide-y divide-border/60">
          {draft.headers.map((row) => {
            const nameIssue = issues[`header:${row.key}:name`];
            const valueIssue = issues[`header:${row.key}:value`];
            const [resolution] = resolveReferences(
              parseSettingValue(row.raw),
              group,
              targets,
            );
            return (
              <li
                key={row.key}
                className="grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.4fr)_1.75rem] items-start gap-x-2 py-1.5"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <TextInput
                    aria-label="Header name"
                    value={row.name}
                    disabled={disabled}
                    invalid={Boolean(nameIssue)}
                    placeholder="Authorization"
                    onChange={(event) =>
                      update(row.key, { name: event.target.value })
                    }
                    className="font-mono text-xs"
                  />
                  {nameIssue ? (
                    <p role="alert" className="text-xs text-status-critical">
                      {nameIssue}
                    </p>
                  ) : null}
                </div>
                <div className="flex min-w-0 flex-col gap-1">
                  <SuggestInput
                    aria-label={`Value of ${row.name || "header"}`}
                    value={row.raw}
                    disabled={disabled}
                    onValueChange={(raw) => update(row.key, { raw })}
                    complete={(text, caret) =>
                      completeVaultReference(text, caret, catalog)
                    }
                    invalid={Boolean(valueIssue)}
                    placeholder="value or @vault("
                    className="h-8 px-2.5 font-mono text-xs"
                  />
                  {valueIssue ? (
                    <p role="alert" className="text-xs text-status-critical">
                      {valueIssue}
                    </p>
                  ) : resolution ? (
                    <span>
                      <RefChip resolution={resolution} />
                    </span>
                  ) : null}
                </div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove ${row.name || "header"}`}
                  disabled={disabled}
                  className="mt-0.5 text-muted-foreground"
                  onClick={() =>
                    onChange({
                      headers: draft.headers.filter(
                        (other) => other.key !== row.key,
                      ),
                    })
                  }
                >
                  <X />
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
      <Button
        variant="ghost"
        size="sm"
        disabled={disabled}
        className="w-fit text-muted-foreground"
        onClick={() => onChange({ headers: [...draft.headers, headerRow()] })}
      >
        <Plus />
        Header
      </Button>
    </div>
  );
}

function CommandEditor({
  draft,
  onChange,
  issues,
  disabled,
}: Omit<JobFieldProps, "row" | "group">) {
  const set = (index: number, value: string) =>
    onChange({
      command: draft.command.map((arg, at) => (at === index ? value : arg)),
    });
  const add = () => onChange({ command: [...draft.command, ""] });
  return (
    <div className="flex flex-col gap-1">
      <ol className="flex flex-col gap-1">
        {draft.command.map((arg, index) => {
          const issue = issues[`command.${index}`];
          return (
            <li key={index} className="flex flex-col gap-0.5">
              <div className="grid grid-cols-[1.5rem_minmax(0,1fr)_1.75rem] items-center gap-x-2">
                <span className="text-right font-mono text-[11px] text-muted-foreground tabular-nums">
                  {index}
                </span>
                <TextInput
                  aria-label={`Argument ${index}`}
                  value={arg}
                  disabled={disabled}
                  invalid={Boolean(issue)}
                  placeholder={index === 0 ? "bun" : "arg"}
                  onChange={(event) => set(index, event.target.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      index === draft.command.length - 1
                    ) {
                      event.preventDefault();
                      add();
                    }
                  }}
                  className="font-mono text-xs"
                />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove argument ${index}`}
                  disabled={disabled || draft.command.length === 1}
                  className="text-muted-foreground"
                  onClick={() =>
                    onChange({
                      command: draft.command.filter((_, at) => at !== index),
                    })
                  }
                >
                  <X />
                </Button>
              </div>
              {issue ? (
                <p role="alert" className="pl-8 text-xs text-status-critical">
                  {issue}
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>
      <Button
        variant="ghost"
        size="sm"
        disabled={disabled}
        className="ml-6 w-fit text-muted-foreground"
        onClick={add}
      >
        <Plus />
        Argument
      </Button>
    </div>
  );
}

export function TargetFields({
  draft,
  onChange,
  issues,
  group,
  row: Row,
  disabled,
}: JobFieldProps) {
  const { sites, slotsOf } = useGroupSites(group);
  const site = sites.find((entry) => entry.name === draft.site);
  const siteOptions: ComboboxOption[] = sites.map((entry) => ({
    value: entry.name,
    label: entry.name,
    icon: (
      <ResourceMark
        type="Deniz.Web/sites"
        framework={frameworkOf(entry)}
        size="sm"
      />
    ),
  }));
  const slotNames = [
    ...new Set([SCHEDULER_DEFAULT_SLOT, ...slotsOf(site)]),
  ].map((value) => ({ value }));

  const switchKind = (kind: TargetKind) => {
    const patch: Partial<JobDraft> = { kind };
    if (kind !== "exec" && draft.kind !== "exec") {
      const previous = DEFAULT_METHOD[draft.kind];
      if (draft.method === previous) patch.method = DEFAULT_METHOD[kind];
    } else if (kind !== "exec") {
      patch.method = DEFAULT_METHOD[kind];
    }
    if (kind !== "url" && draft.site === "" && sites[0]) {
      patch.site = sites[0].name;
    }
    onChange(patch);
  };

  return (
    <>
      <Row label="Kind">
        <KindSwitch
          value={draft.kind}
          onChange={switchKind}
          disabled={disabled}
        />
      </Row>
      {draft.kind === "url" ? (
        <Row label="URL" htmlFor="job-url" issue={issues.url}>
          <TextInput
            id="job-url"
            value={draft.url}
            disabled={disabled}
            invalid={Boolean(issues.url)}
            placeholder="https://"
            onChange={(event) => onChange({ url: event.target.value })}
            className="font-mono text-xs"
          />
        </Row>
      ) : (
        <>
          <Row label="Site" htmlFor="job-site" issue={issues.site}>
            <ChoiceInput
              id="job-site"
              value={draft.site}
              options={siteOptions}
              disabled={disabled}
              placeholder={sites.length === 0 ? "No sites" : "Choose a site"}
              searchPlaceholder="Site"
              invalid={Boolean(issues.site)}
              onChange={(next) => onChange({ site: next })}
            />
          </Row>
          <Row label="Slot" htmlFor="job-slot" issue={issues.slot}>
            <SuggestInput
              id="job-slot"
              value={draft.slot}
              onValueChange={(slot) => onChange({ slot })}
              complete={(text) => completeWhole(text, slotNames)}
              openOnFocus
              disabled={disabled}
              invalid={Boolean(issues.slot)}
              className="h-8 px-2.5 font-mono text-xs"
            />
          </Row>
        </>
      )}
      {draft.kind === "site" ? (
        <Row label="Path" htmlFor="job-path" issue={issues.path}>
          <TextInput
            id="job-path"
            value={draft.path}
            disabled={disabled}
            invalid={Boolean(issues.path)}
            placeholder="/api/cron"
            onChange={(event) => onChange({ path: event.target.value })}
            className="font-mono text-xs"
          />
        </Row>
      ) : null}
      {draft.kind === "exec" ? (
        <>
          <Row label="Command" issue={issues.command}>
            <CommandEditor
              draft={draft}
              onChange={onChange}
              issues={issues}
              disabled={disabled}
            />
          </Row>
          <Row label="Shell" htmlFor="job-shell">
            <div className="flex h-8 items-center gap-3">
              <Switch
                id="job-shell"
                checked={draft.shell}
                disabled={disabled}
                onCheckedChange={(shell) => onChange({ shell })}
              />
              <code className="truncate font-mono text-xs text-muted-foreground">
                {draft.shell ? "/bin/sh -c" : "argv"}
              </code>
            </div>
          </Row>
        </>
      ) : (
        <>
          <Row label="Method" htmlFor="job-method">
            <ChoiceInput
              id="job-method"
              value={draft.method}
              options={METHOD_OPTIONS}
              disabled={disabled}
              onChange={(next) => {
                const method = SCHEDULER_JOB_METHODS.find(
                  (entry) => entry === next,
                );
                if (method) onChange({ method });
              }}
              className="w-32 font-mono text-xs"
            />
          </Row>
          <Row label="Headers">
            <HeadersEditor
              draft={draft}
              onChange={onChange}
              issues={issues}
              group={group}
              disabled={disabled}
            />
          </Row>
          <Row label="Body" htmlFor="job-body" issue={issues.body}>
            <textarea
              id="job-body"
              value={draft.body}
              disabled={disabled}
              rows={3}
              spellCheck={false}
              placeholder="—"
              aria-invalid={Boolean(issues.body) || undefined}
              onChange={(event) => onChange({ body: event.target.value })}
              className={cn(INPUT, "h-auto min-h-16 py-1.5 font-mono text-xs")}
            />
          </Row>
        </>
      )}
    </>
  );
}

const ATTEMPT_OPTIONS: ComboboxOption[] = Array.from(
  { length: SCHEDULER_MAX_RETRY_ATTEMPTS + 1 },
  (_, attempts) => ({
    value: String(attempts),
    label: attempts === 0 ? "none" : `${attempts}`,
  }),
);

const CONCURRENCY_OPTIONS: ComboboxOption[] = SCHEDULER_CONCURRENCY.map(
  (value) => ({
    value,
    label: value,
    hint: value === "skip" ? "never overlap" : "overlap",
  }),
);

function seconds(ms: string): string | null {
  const value = Number(ms);
  if (ms.trim() === "" || !Number.isFinite(value)) return null;
  return value >= 60_000
    ? `${(value / 60_000).toFixed(value % 60_000 === 0 ? 0 : 1)} min`
    : `${(value / 1000).toFixed(value % 1000 === 0 ? 0 : 1)} s`;
}

function MsInput({
  id,
  value,
  onChange,
  invalid,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  invalid: boolean;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center gap-3">
      <TextInput
        id={id}
        value={value}
        inputMode="numeric"
        disabled={disabled}
        invalid={invalid}
        onChange={(event) => onChange(event.target.value)}
        className="max-w-36 font-mono text-xs tabular-nums"
      />
      <span className="text-xs text-muted-foreground tabular-nums">
        {seconds(value) ?? ""}
      </span>
    </div>
  );
}

export function ExecutionFields({
  draft,
  onChange,
  issues,
  row: Row,
  disabled,
}: JobFieldProps) {
  return (
    <>
      <Row label="Timeout ms" htmlFor="job-timeout" issue={issues.timeoutMs}>
        <MsInput
          id="job-timeout"
          value={draft.timeoutMs}
          disabled={disabled}
          invalid={Boolean(issues.timeoutMs)}
          onChange={(timeoutMs) => onChange({ timeoutMs })}
        />
      </Row>
      <Row label="Retries" htmlFor="job-retries" issue={issues.retryAttempts}>
        <ChoiceInput
          id="job-retries"
          value={draft.retryAttempts}
          options={ATTEMPT_OPTIONS}
          disabled={disabled}
          onChange={(retryAttempts) => onChange({ retryAttempts })}
          className="w-32"
        />
      </Row>
      {draft.retryAttempts !== "0" ? (
        <Row
          label="Backoff ms"
          htmlFor="job-backoff"
          issue={issues.retryBackoffMs}
        >
          <MsInput
            id="job-backoff"
            value={draft.retryBackoffMs}
            disabled={disabled}
            invalid={Boolean(issues.retryBackoffMs)}
            onChange={(retryBackoffMs) => onChange({ retryBackoffMs })}
          />
        </Row>
      ) : null}
      <Row label="Concurrency" htmlFor="job-concurrency">
        <ChoiceInput
          id="job-concurrency"
          value={draft.concurrency}
          options={CONCURRENCY_OPTIONS}
          disabled={disabled}
          onChange={(next) =>
            onChange({ concurrency: next === "allow" ? "allow" : "skip" })
          }
          className="w-48"
        />
      </Row>
    </>
  );
}

const FAILURE_OPTIONS: ComboboxOption[] = Array.from(
  { length: 10 },
  (_, index) => ({
    value: String(index + 1),
    label: `${index + 1}`,
    hint: index === 0 ? "every failure" : "in a row",
  }),
);

export function NotifyFields({
  draft,
  onChange,
  issues,
  row: Row,
  disabled,
}: JobFieldProps) {
  return (
    <>
      <Row
        label="Notify after"
        htmlFor="job-notify-after"
        issue={issues.notifyAfter}
      >
        <ChoiceInput
          id="job-notify-after"
          value={draft.notifyAfter}
          options={FAILURE_OPTIONS}
          disabled={disabled}
          onChange={(notifyAfter) => onChange({ notifyAfter })}
          className="w-40"
        />
      </Row>
      <Row label="On recovery" htmlFor="job-recovery">
        <div className="flex h-8 items-center">
          <Switch
            id="job-recovery"
            checked={draft.notifyOnRecovery}
            disabled={disabled}
            onCheckedChange={(notifyOnRecovery) =>
              onChange({ notifyOnRecovery })
            }
          />
        </div>
      </Row>
    </>
  );
}
