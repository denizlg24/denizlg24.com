"use client";

import { FilterBar } from "@repo/console/filter-bar";
import {
  ConsolePage,
  ConsoleSection,
  ConsoleTitle,
  EmptyLine,
  LoadFailure,
  ROW_CONTROL,
} from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import {
  formatSort,
  parseSort,
  type SortState,
  sortRows,
  toggleSort,
} from "@repo/console/sort";
import { LABEL_CLASS, SortHeader } from "@repo/console/sort-header";
import { useUrlState } from "@repo/console/use-url-state";
import {
  ACTIVITY_SEVERITIES,
  type AlertRule,
  type AlertRuleCreate,
  type NotificationTestResult,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Skeleton } from "@repo/ui/skeleton";
import { Switch } from "@repo/ui/switch";
import { cn } from "@repo/ui/utils";
import { ChevronRight, Loader2, Plus, Send, Trash2 } from "lucide-react";
import Link from "next/link";
import { Suspense, useState } from "react";
import { toast } from "sonner";
import { RuleFields } from "@/components/alerts/rule-fields";
import { ArmedButton } from "@/components/armed-button";
import { Ago, Dot, MetaList, TONE_TEXT, type Tone } from "@/components/marks";
import { SEVERITY_TONE } from "@/lib/activity";
import {
  ALERT_SORTS,
  type AlertSort,
  alertSortValue,
  conditionText,
  formatMetricValue,
  lastFiredByRule,
  ruleInput,
  seriesSource,
} from "@/lib/alerts";
import { api, errorMessage } from "@/lib/api";
import {
  ALL,
  alertRulesQuery,
  metricCatalogQuery,
  notificationsQuery,
} from "@/lib/queries";
import { useQuery } from "@/lib/query";

const DEFAULT_SORT: SortState<AlertSort> = { key: "state", desc: false };
const NOTIFICATIONS_SHOWN = 25;
const STATE_OPTIONS: readonly { value: string; label: string; tone: Tone }[] = [
  { value: "firing", label: "Firing", tone: "critical" },
  { value: "ok", label: "OK", tone: "good" },
  { value: "off", label: "Off", tone: "muted" },
];

const ROW =
  "grid min-h-11 grid-cols-[1rem_minmax(0,1fr)_5rem_2.5rem] items-center gap-x-4 md:grid-cols-[1rem_minmax(0,1.2fr)_minmax(0,1.3fr)_6rem_5.5rem_2.5rem]";

async function saveRule(
  rule: AlertRule,
  patch: Partial<AlertRuleCreate>,
): Promise<void> {
  try {
    const next = await api.alerts.update(rule.id, {
      ...ruleInput(rule),
      ...patch,
    });
    const rules = alertRulesQuery.snapshot(ALL).data;
    if (rules) {
      alertRulesQuery.prime(
        ALL,
        rules.map((entry) => (entry.id === next.id ? next : entry)),
      );
    }
  } catch (error) {
    toast.error(errorMessage(error));
    throw error;
  }
}

function StateLabel({ rule }: { rule: AlertRule }) {
  if (!rule.enabled) {
    return <span className="text-xs text-muted-foreground">Off</span>;
  }
  const firing = rule.state === "firing";
  return (
    <span className="flex min-w-0 items-center gap-2 text-xs">
      <Dot
        tone={firing ? SEVERITY_TONE[rule.severity] : "good"}
        pulse={firing}
      />
      <span
        className={
          firing
            ? TONE_TEXT[SEVERITY_TONE[rule.severity]]
            : "text-accent-strong"
        }
      >
        {firing ? "Firing" : "OK"}
      </span>
      {firing && rule.stateSince ? (
        <Ago value={rule.stateSince} className="text-muted-foreground" />
      ) : null}
    </span>
  );
}

function EnabledSwitch({ rule }: { rule: AlertRule }) {
  const [pending, setPending] = useState(false);
  return (
    <Switch
      size="sm"
      aria-label={`${rule.name} enabled`}
      checked={rule.enabled}
      disabled={pending}
      onCheckedChange={(enabled) => {
        setPending(true);
        void saveRule(rule, { enabled })
          .catch(() => {})
          .finally(() => setPending(false));
      }}
    />
  );
}

function TestNotification() {
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<NotificationTestResult | null>(null);
  return (
    <span className="flex items-center gap-3">
      {result ? (
        <span className="flex items-center gap-2.5 text-[11px]">
          {result.deliveries.map((delivery) => (
            <span
              key={delivery.channel}
              title={delivery.error ?? undefined}
              className={cn(
                "flex items-center gap-1",
                !delivery.enabled
                  ? "text-muted-foreground"
                  : delivery.sent
                    ? "text-status-good"
                    : "text-status-critical",
              )}
            >
              {delivery.channel}
              <span className="text-muted-foreground">
                {!delivery.enabled ? "off" : delivery.sent ? "sent" : "failed"}
              </span>
            </span>
          ))}
        </span>
      ) : null}
      <Button
        size="sm"
        variant="ghost"
        disabled={pending}
        onClick={() => {
          setPending(true);
          api.alerts
            .testNotification()
            .then((next) => {
              setResult(next);
              notificationsQuery.invalidate();
            })
            .catch((error: unknown) => toast.error(errorMessage(error)))
            .finally(() => setPending(false));
        }}
      >
        {pending ? <Loader2 className="animate-spin" /> : <Send />}
        Send test
      </Button>
    </span>
  );
}

function Notifications() {
  const events = useQuery(notificationsQuery, ALL, { intervalMs: 60_000 });
  const items = (events.data ?? []).slice(0, NOTIFICATIONS_SHOWN);
  return (
    <ConsoleSection
      label="Notifications"
      count={events.data?.length}
      actions={<TestNotification />}
    >
      {!events.data ? (
        events.loading ? (
          <Skeleton className="h-40 w-full" />
        ) : (
          <LoadFailure
            error={events.error}
            onRetry={() => void events.reload()}
          />
        )
      ) : items.length === 0 ? (
        <EmptyLine label="No notifications" />
      ) : (
        <ul className="flex flex-col divide-y divide-border/60">
          {items.map((event) => (
            <li
              key={event.id}
              className="grid min-h-10 grid-cols-[minmax(0,1fr)_4rem] items-center gap-x-4 py-1.5 md:grid-cols-[minmax(0,1fr)_10rem_7rem_4rem]"
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <Dot tone={SEVERITY_TONE[event.severity]} />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-[13px] text-accent-strong">
                    {event.lastPayload?.title ?? event.type}
                  </span>
                  {event.lastPayload?.message ? (
                    <span className="truncate text-[11px] text-muted-foreground">
                      {event.lastPayload.message}
                    </span>
                  ) : null}
                </span>
              </span>
              <span className="hidden truncate font-mono text-[11px] text-muted-foreground md:block">
                {event.type}
              </span>
              <span className="hidden text-xs tabular-nums text-muted-foreground md:block">
                {event.sendCount} sent
                {event.suppressedCount > 0
                  ? ` · ${event.suppressedCount} held`
                  : ""}
              </span>
              <span className="text-right text-xs text-muted-foreground">
                <Ago value={event.lastSeenAt} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </ConsoleSection>
  );
}

function AlertsSkeleton() {
  return (
    <ConsolePage className="gap-6">
      <Skeleton className="h-8 w-40" />
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-96 w-full" />
    </ConsolePage>
  );
}

function Alerts() {
  const url = useUrlState();
  const rules = useQuery(alertRulesQuery, ALL, { intervalMs: 30_000 });
  const catalog = useQuery(metricCatalogQuery, ALL);
  const events = useQuery(notificationsQuery, ALL, { intervalMs: 60_000 });
  const [open, setOpen] = useState<string | null>(null);

  if (!rules.data) {
    if (rules.loading) return <AlertsSkeleton />;
    return (
      <ConsolePage>
        <LoadFailure error={rules.error} onRetry={() => void rules.reload()} />
      </ConsolePage>
    );
  }

  const all = rules.data;
  const fired = lastFiredByRule(events.data ?? []);
  const query = url.get("q");
  const states = url.getAll("state");
  const severities = url.getAll("severity");
  const sources = url.getAll("source");
  const sort = parseSort(url.get("sort"), ALERT_SORTS, DEFAULT_SORT);
  const stateOf = (rule: AlertRule) =>
    !rule.enabled ? "off" : rule.state === "firing" ? "firing" : "ok";
  const filtered = all.filter(
    (rule) =>
      (states.length === 0 || states.includes(stateOf(rule))) &&
      (severities.length === 0 || severities.includes(rule.severity)) &&
      (sources.length === 0 || sources.includes(seriesSource(rule.series))) &&
      matchesQuery(query, [rule.name, rule.series, rule.description]),
  );
  const sorted = sortRows(filtered, sort, (rule, key) =>
    alertSortValue(rule, key, fired.get(rule.id)),
  );
  const onSort = (column: AlertSort) =>
    url.set({ sort: formatSort(toggleSort(sort, column, ["fired"])) });
  const count = (predicate: (rule: AlertRule) => boolean) =>
    all.filter(predicate).length;
  const firing = count((rule) => stateOf(rule) === "firing");
  const sourceNames = [
    ...new Set(all.map((rule) => seriesSource(rule.series))),
  ].sort();
  const remove = async (rule: AlertRule) => {
    try {
      await api.alerts.remove(rule.id);
      alertRulesQuery.prime(
        ALL,
        all.filter((entry) => entry.id !== rule.id),
      );
      toast.success(`Deleted ${rule.name}`);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  return (
    <ConsolePage className="gap-10">
      <div className="flex flex-col gap-6">
        <ConsoleTitle
          title="Alerts"
          actions={
            <Button size="sm" asChild>
              <Link href="/operations/alerts/new">
                <Plus />
                New rule
              </Link>
            </Button>
          }
          meta={
            <MetaList
              items={[
                <span key="rules">
                  {count((rule) => rule.enabled)}/{all.length} rules on
                </span>,
                firing > 0 ? (
                  <span key="firing" className="text-status-critical">
                    {firing} firing
                  </span>
                ) : (
                  <span key="quiet">none firing</span>
                ),
              ]}
            />
          }
        />
        <FilterBar
          primary
          query={query}
          onQueryChange={(value) => url.set({ q: value })}
          placeholder="Search rules and metrics"
          shown={filtered.length}
          total={all.length}
          facets={[
            {
              key: "state",
              label: "State",
              options: STATE_OPTIONS.map((option) => ({
                value: option.value,
                label: option.label,
                icon: <Dot tone={option.tone} />,
                hint: count((rule) => stateOf(rule) === option.value),
              })),
              selected: states,
              onChange: (value) => url.set({ state: value }),
            },
            {
              key: "severity",
              label: "Severity",
              options: ACTIVITY_SEVERITIES.map((severity) => ({
                value: severity,
                label: severity,
                icon: <Dot tone={SEVERITY_TONE[severity]} />,
                hint: count((rule) => rule.severity === severity),
              })),
              selected: severities,
              onChange: (value) => url.set({ severity: value }),
            },
            {
              key: "source",
              label: "Source",
              options: sourceNames.map((source) => ({
                value: source,
                label: source,
                hint: count((rule) => seriesSource(rule.series) === source),
              })),
              selected: sources,
              onChange: (value) => url.set({ source: value }),
            },
          ]}
        />
        {sorted.length === 0 ? (
          <EmptyLine label={all.length === 0 ? "No rules" : "No matches"} />
        ) : (
          <div className="flex flex-col">
            <div className={cn(ROW, "h-8 min-h-0 border-b")}>
              <span />
              <SortHeader column="name" sort={sort} onSort={onSort}>
                Rule
              </SortHeader>
              <SortHeader
                column="metric"
                sort={sort}
                onSort={onSort}
                className="hidden md:inline-flex"
              >
                Condition
              </SortHeader>
              <SortHeader column="state" sort={sort} onSort={onSort}>
                State
              </SortHeader>
              <SortHeader
                column="fired"
                sort={sort}
                onSort={onSort}
                align="end"
                className="hidden md:inline-flex"
              >
                Last fired
              </SortHeader>
              <span className={cn(LABEL_CLASS, "sr-only")}>On</span>
            </div>
            <ul className="flex flex-col divide-y divide-border/60">
              {sorted.map((rule) => {
                const expanded = open === rule.id;
                return (
                  <li key={rule.id} className="flex flex-col">
                    <div
                      className={cn(
                        ROW,
                        "relative -mx-2 px-2 py-1.5 transition-colors hover:bg-surface/60",
                        expanded && "bg-surface/60",
                      )}
                    >
                      <ChevronRight
                        aria-hidden
                        className={cn(
                          "size-3.5 text-muted-foreground transition-transform",
                          expanded && "rotate-90",
                        )}
                      />
                      <button
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => setOpen(expanded ? null : rule.id)}
                        className="flex min-w-0 flex-col text-left after:absolute after:inset-0 focus-visible:outline-none"
                      >
                        <span
                          className={cn(
                            "truncate text-[13px] font-medium",
                            rule.enabled
                              ? "text-accent-strong"
                              : "text-muted-foreground",
                          )}
                        >
                          {rule.name}
                        </span>
                        <span className="truncate font-mono text-[11px] text-muted-foreground">
                          {rule.series}
                        </span>
                      </button>
                      <span className="hidden min-w-0 flex-col md:flex">
                        <span className="truncate font-mono text-xs text-accent-strong">
                          {conditionText(rule)}
                        </span>
                        <span className="truncate text-[11px] text-muted-foreground">
                          {rule.lastValue === null
                            ? "no samples"
                            : `now ${formatMetricValue(rule.lastValue, rule.unit)}`}
                          {rule.lastEvaluatedAt ? (
                            <>
                              {" · "}
                              <Ago value={rule.lastEvaluatedAt} suffix />
                            </>
                          ) : null}
                        </span>
                      </span>
                      <StateLabel rule={rule} />
                      <span className="hidden text-right text-xs text-muted-foreground md:block">
                        {fired.get(rule.id) ? (
                          <Ago value={fired.get(rule.id)} suffix />
                        ) : (
                          "—"
                        )}
                      </span>
                      <span className={cn(ROW_CONTROL, "flex justify-end")}>
                        <EnabledSwitch rule={rule} />
                      </span>
                    </div>
                    {expanded ? (
                      <div className="border-l-2 border-border py-3 pl-4 md:ml-[0.4rem]">
                        <RuleFields
                          draft={ruleInput(rule)}
                          catalog={catalog.data ?? []}
                          onCommit={(patch) => saveRule(rule, patch)}
                          trailing={[
                            {
                              label: "",
                              value: (
                                <ArmedButton
                                  label="Delete rule"
                                  armedLabel="Confirm delete"
                                  icon={<Trash2 />}
                                  onConfirm={() => remove(rule)}
                                  className="-ml-2"
                                />
                              ),
                            },
                          ]}
                        />
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
      <Notifications />
    </ConsolePage>
  );
}

export default function AlertsPage() {
  return (
    <Suspense fallback={<AlertsSkeleton />}>
      <Alerts />
    </Suspense>
  );
}
