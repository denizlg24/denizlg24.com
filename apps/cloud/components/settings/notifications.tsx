"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import {
  type ActivitySeverity,
  NOTIFICATION_CHANNELS,
  type NotificationChannel,
  type NotificationType,
  type SafeNotificationEvent,
} from "@repo/schemas/cloud";
import type {
  NotificationChannelStatus,
  NotificationMatrix,
} from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { EmptyState } from "@repo/ui/empty-state";
import { Section } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import {
  BellOff,
  Check,
  Loader2,
  type LucideIcon,
  Mail,
  Minus,
  Send,
  Smartphone,
  Webhook,
} from "lucide-react";
import { useRef, useState } from "react";
import { FilterBar } from "@/components/console/filter-bar";
import { LoadFailure } from "@/components/console/page";
import { useNow } from "@/components/console/use-now";
import { useUrlState } from "@/components/console/use-url-state";
import { shortAge } from "@/lib/console/format";
import {
  type CellsState,
  cellEnabled,
  cellsState,
  effectivePatch,
  enabledCounts,
  groupOfType,
  isEmptyPatch,
  type MatrixPatch,
  matrixGroups,
  mergePatches,
  notificationTypeLabel,
  optimisticMatrix,
  patchCells,
} from "@/lib/console/notification-matrix";
import { matchesQuery } from "@/lib/console/search";
import { useQuery } from "@/lib/platform-store";
import {
  isNotificationsNotConfigured,
  NOTIFICATIONS_NOT_CONFIGURED,
  notifications,
} from "@/lib/settings-api";
import {
  notificationChannelsQuery,
  notificationHistoryQuery,
  notificationPreferencesQuery,
  SINGLE,
} from "@/lib/settings-queries";

const CHANNEL_LABEL: Record<NotificationChannel, string> = {
  email: "Email",
  webhook: "Webhook",
  mobile: "Mobile",
};

const CHANNEL_ICON: Record<NotificationChannel, LucideIcon> = {
  email: Mail,
  webhook: Webhook,
  mobile: Smartphone,
};

const SEVERITY_DOT: Record<ActivitySeverity, string> = {
  info: "bg-status-info",
  warn: "bg-status-warning",
  error: "bg-status-critical",
};

const SEVERITY_LABEL: Record<ActivitySeverity, string> = {
  info: "Info",
  warn: "Warning",
  error: "Error",
};

type TestResult =
  | { kind: "pending" }
  | { kind: "sent"; at: number }
  | { kind: "failed"; message: string };

function ChannelRow({
  status,
  enabled,
  total,
  result,
  onTest,
}: {
  status: NotificationChannelStatus;
  enabled: number | null;
  total: number;
  result: TestResult | undefined;
  onTest: () => void;
}) {
  const Icon = CHANNEL_ICON[status.channel];
  const now = useNow(15_000, result?.kind === "sent");
  return (
    <li className="grid min-h-14 grid-cols-[1.75rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2.5 sm:grid-cols-[1.75rem_minmax(0,1fr)_6rem_auto]">
      <span
        className={cn(
          "flex size-7 items-center justify-center rounded-md",
          status.configured
            ? "bg-accent/30 text-accent-strong dark:bg-accent/20"
            : "bg-surface text-muted-foreground dark:bg-muted/50",
        )}
      >
        <Icon className="size-3.5" />
      </span>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[13px] font-medium text-accent-strong">
          {CHANNEL_LABEL[status.channel]}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              status.configured ? "bg-status-good" : "bg-muted-foreground/40",
            )}
          />
          {status.configured ? (
            <span className="truncate font-mono">{status.target ?? "—"}</span>
          ) : (
            "Not configured"
          )}
        </span>
        {result?.kind === "failed" ? (
          <span role="alert" className="text-xs text-status-critical">
            {result.message}
          </span>
        ) : null}
      </div>
      <span className="hidden text-right text-xs tabular-nums text-muted-foreground sm:block">
        {enabled === null ? "—" : `${enabled}/${total} types`}
      </span>
      <div className="flex items-center justify-end gap-2">
        {result?.kind === "sent" ? (
          <span
            role="status"
            className="flex items-center gap-1 text-xs text-status-good"
          >
            <Check className="size-3" />
            Sent {shortAge(new Date(result.at).toISOString(), now)}
          </span>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          disabled={!status.configured || result?.kind === "pending"}
          onClick={onTest}
          className="text-muted-foreground"
        >
          {result?.kind === "pending" ? (
            <Loader2 className="animate-spin" />
          ) : (
            <Send />
          )}
          Test
        </Button>
      </div>
    </li>
  );
}

function Channels({ matrix }: { matrix: NotificationMatrix | null }) {
  const channels = useQuery(notificationChannelsQuery, SINGLE);
  const [results, setResults] = useState<
    Partial<Record<NotificationChannel, TestResult>>
  >({});
  const counts = matrix ? enabledCounts(matrix) : null;
  const total = matrixGroups().reduce(
    (sum, group) => sum + group.types.length,
    0,
  );
  const noDispatcher =
    channels.error !== null &&
    !channels.unreachable &&
    channels.code === NOTIFICATIONS_NOT_CONFIGURED;

  const test = async (channel: NotificationChannel) => {
    setResults((current) => ({ ...current, [channel]: { kind: "pending" } }));
    let result: TestResult;
    try {
      const deliveries = await notifications.test(channel);
      const delivery = deliveries.find((entry) => entry.channel === channel);
      result = delivery?.sent
        ? { kind: "sent", at: Date.now() }
        : { kind: "failed", message: delivery?.error ?? "Not delivered" };
    } catch (error) {
      result = {
        kind: "failed",
        message: isNotificationsNotConfigured(error)
          ? "No dispatcher"
          : errorMessage(error),
      };
    }
    setResults((current) => ({ ...current, [channel]: result }));
  };

  const configured = channels.data?.filter((entry) => entry.configured).length;

  return (
    <Section
      title="Channels"
      count={
        channels.data ? `${configured ?? 0}/${channels.data.length}` : undefined
      }
    >
      {noDispatcher ? (
        <div className="flex items-center gap-2 py-2 text-[13px] text-muted-foreground">
          <BellOff className="size-3.5" />
          No dispatcher on this host
        </div>
      ) : channels.data ? (
        <ul className="flex flex-col divide-y divide-border/60">
          {NOTIFICATION_CHANNELS.map((channel) => {
            const status = channels.data?.find(
              (entry) => entry.channel === channel,
            ) ?? { channel, configured: false, target: null };
            return (
              <ChannelRow
                key={channel}
                status={status}
                enabled={counts ? counts[channel] : null}
                total={total}
                result={results[channel]}
                onTest={() => void test(channel)}
              />
            );
          })}
        </ul>
      ) : channels.error ? (
        <LoadFailure
          error={channels.error}
          unreachable={channels.unreachable}
          onRetry={() => void channels.reload()}
        />
      ) : (
        <ul className="flex flex-col divide-y divide-border/60">
          {NOTIFICATION_CHANNELS.map((channel) => (
            <li key={channel} className="flex h-14 items-center gap-3">
              <Skeleton className="size-7 rounded-md" />
              <div className="flex flex-col gap-1.5">
                <Skeleton className="h-3 w-16" />
                <Skeleton className="h-2.5 w-28" />
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function MatrixToggle({
  state,
  label,
  onToggle,
  dim = false,
  strong = false,
}: {
  state: CellsState;
  label: string;
  onToggle: (next: boolean) => void;
  dim?: boolean;
  /** Group and column toggles: drawn a touch heavier than a cell. */
  strong?: boolean;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={state === "mixed" ? "mixed" : state === "on"}
      aria-label={label}
      title={label}
      onClick={() => onToggle(state !== "on")}
      className={cn(
        "group/toggle flex size-8 items-center justify-center rounded-md transition-colors hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        dim && "opacity-55",
      )}
    >
      <span
        className={cn(
          "flex size-4 items-center justify-center rounded-[4px] border transition-colors",
          state === "off"
            ? "border-border bg-background group-hover/toggle:border-muted-foreground/60 dark:bg-border/30"
            : strong
              ? "border-accent-strong bg-accent-strong text-background"
              : "border-primary bg-primary text-primary-foreground",
        )}
      >
        {state === "on" ? (
          <Check className="size-3" strokeWidth={3} />
        ) : state === "mixed" ? (
          <Minus className="size-3" strokeWidth={3} />
        ) : null}
      </span>
    </button>
  );
}

type SaveState = { kind: "idle" } | { kind: "saving" } | { kind: "saved" };

interface SaveFailure {
  message: string;
  patch: MatrixPatch;
}

const MATRIX_ROW =
  "grid grid-cols-[minmax(0,1fr)_repeat(3,2.75rem)] items-center gap-x-1 sm:grid-cols-[minmax(0,1fr)_repeat(3,4.5rem)]";

/**
 * The type × channel matrix. Every toggle shows at once; writes go out one at
 * a time, and toggles made while one is in flight are merged into the next.
 * A failed write is dropped from the pending list, which is the rollback.
 */
function Preferences({
  server,
  channels,
}: {
  server: NotificationMatrix;
  channels: readonly NotificationChannelStatus[] | null;
}) {
  const [pending, setPending] = useState<MatrixPatch[]>([]);
  const [save, setSave] = useState<SaveState>({ kind: "idle" });
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  const queue = useRef<MatrixPatch[]>([]);
  const busy = useRef(false);
  const shown = optimisticMatrix(server, pending);
  const groups = matrixGroups();
  const allTypes = groups.flatMap((group) => group.types);

  const drain = async () => {
    if (busy.current) return;
    busy.current = true;
    while (queue.current.length > 0) {
      const taken = queue.current.length;
      const intent = queue.current.slice(0, taken).reduce(mergePatches, {});
      const confirmed =
        notificationPreferencesQuery.snapshot(SINGLE).data ?? server;
      const batch = effectivePatch(confirmed, intent);
      if (isEmptyPatch(batch)) {
        queue.current = queue.current.slice(taken);
        setPending([...queue.current]);
        continue;
      }
      setSave({ kind: "saving" });
      try {
        const matrix = await notifications.updatePreferences(batch);
        notificationPreferencesQuery.prime(SINGLE, matrix);
        queue.current = queue.current.slice(taken);
        setSave(
          queue.current.length > 0 ? { kind: "saving" } : { kind: "saved" },
        );
      } catch (error) {
        queue.current = queue.current.slice(taken);
        setFailure({ message: errorMessage(error), patch: intent });
        setSave({ kind: "idle" });
      }
      setPending([...queue.current]);
    }
    busy.current = false;
  };

  const edit = (patch: MatrixPatch) => {
    if (isEmptyPatch(effectivePatch(shown, patch))) return;
    queue.current = [...queue.current, patch];
    setPending([...queue.current]);
    void drain();
  };

  const unconfigured = (channel: NotificationChannel) =>
    channels !== null &&
    !channels.some((entry) => entry.channel === channel && entry.configured);

  return (
    <Section title="Preferences">
      <p aria-live="polite" className="sr-only">
        {save.kind === "saving"
          ? "Saving"
          : save.kind === "saved"
            ? "Saved"
            : failure
              ? `Not saved: ${failure.message}`
              : ""}
      </p>
      <div
        role="table"
        aria-label="Notification preferences"
        className="flex max-w-2xl flex-col"
      >
        <div
          role="row"
          className={cn(
            MATRIX_ROW,
            "sticky top-12 z-10 border-b bg-background/95 py-1 backdrop-blur-sm md:top-0",
          )}
        >
          <span
            role="columnheader"
            className="flex min-w-0 items-end self-stretch pb-1.5"
          >
            <span className="sr-only">Type</span>
            {save.kind === "idle" && !failure ? null : (
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                {failure ? (
                  <>
                    <span
                      title={failure.message}
                      className="min-w-0 truncate text-status-critical"
                    >
                      Not saved · {failure.message}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setFailure(null);
                        edit(failure.patch);
                      }}
                      className="shrink-0 rounded-sm px-1 font-medium text-accent-strong underline-offset-2 hover:underline"
                    >
                      Retry
                    </button>
                  </>
                ) : save.kind === "saving" ? (
                  <>
                    <Loader2 className="size-3 shrink-0 animate-spin" />
                    Saving
                  </>
                ) : (
                  <>
                    <Check className="size-3 shrink-0 text-status-good" />
                    Saved
                  </>
                )}
              </span>
            )}
          </span>
          {NOTIFICATION_CHANNELS.map((channel) => {
            const Icon = CHANNEL_ICON[channel];
            return (
              <div
                key={channel}
                role="columnheader"
                className="flex flex-col items-center gap-0.5"
              >
                <span
                  className={cn(
                    "flex items-center gap-1 text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase",
                    unconfigured(channel) && "opacity-60",
                  )}
                  title={
                    unconfigured(channel)
                      ? `${CHANNEL_LABEL[channel]} · not configured`
                      : CHANNEL_LABEL[channel]
                  }
                >
                  <Icon className="size-3 sm:hidden" />
                  <span className="hidden sm:inline">
                    {CHANNEL_LABEL[channel]}
                  </span>
                </span>
                <MatrixToggle
                  strong
                  state={cellsState(shown, allTypes, [channel])}
                  label={`All types by ${CHANNEL_LABEL[channel].toLowerCase()}`}
                  onToggle={(value) =>
                    edit(patchCells(allTypes, [channel], value))
                  }
                />
              </div>
            );
          })}
        </div>
        {groups.map((group) => (
          <div key={group.id} role="rowgroup" className="flex flex-col">
            <div role="row" className={cn(MATRIX_ROW, "mt-4 pb-0.5")}>
              <span
                role="rowheader"
                className="flex min-w-0 items-center gap-2 text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase"
              >
                <span className="truncate">{group.label}</span>
                <span className="tabular-nums text-muted-foreground/70">
                  {group.types.length}
                </span>
              </span>
              {NOTIFICATION_CHANNELS.map((channel) => (
                <div key={channel} role="cell" className="flex justify-center">
                  <MatrixToggle
                    strong
                    dim={unconfigured(channel)}
                    state={cellsState(shown, group.types, [channel])}
                    label={`${group.label} by ${CHANNEL_LABEL[channel].toLowerCase()}`}
                    onToggle={(value) =>
                      edit(patchCells(group.types, [channel], value))
                    }
                  />
                </div>
              ))}
            </div>
            <div className="flex flex-col divide-y divide-border/50 border-t border-border/70">
              {group.types.map((type) => (
                <TypeRow
                  key={type}
                  type={type}
                  matrix={shown}
                  dim={unconfigured}
                  onToggle={(channel, value) =>
                    edit(patchCells([type], [channel], value))
                  }
                />
              ))}
            </div>
          </div>
        ))}
      </div>
    </Section>
  );
}

function TypeRow({
  type,
  matrix,
  dim,
  onToggle,
}: {
  type: NotificationType;
  matrix: NotificationMatrix;
  dim: (channel: NotificationChannel) => boolean;
  onToggle: (channel: NotificationChannel, value: boolean) => void;
}) {
  const label = notificationTypeLabel(type);
  return (
    <div
      role="row"
      className={cn(
        MATRIX_ROW,
        "min-h-9 transition-colors hover:bg-surface/40",
      )}
    >
      <span
        role="rowheader"
        title={type}
        className="min-w-0 truncate text-[13px] text-accent-strong"
      >
        {label}
      </span>
      {NOTIFICATION_CHANNELS.map((channel) => (
        <div key={channel} role="cell" className="flex justify-center">
          <MatrixToggle
            dim={dim(channel)}
            state={cellEnabled(matrix, type, channel) ? "on" : "off"}
            label={`${label} by ${CHANNEL_LABEL[channel].toLowerCase()}`}
            onToggle={(value) => onToggle(channel, value)}
          />
        </div>
      ))}
    </div>
  );
}

function MatrixSkeleton() {
  return (
    <div className="flex flex-col gap-2.5">
      {[55, 40, 62, 48, 35, 58, 44].map((width) => (
        <div key={width} className={cn(MATRIX_ROW, "h-7")}>
          <Skeleton className="h-3" style={{ width: `${width}%` }} />
          {NOTIFICATION_CHANNELS.map((channel) => (
            <Skeleton key={channel} className="mx-auto size-4 rounded-[4px]" />
          ))}
        </div>
      ))}
    </div>
  );
}

const HISTORY_PAGE = 25;

function eventTitle(event: SafeNotificationEvent): string {
  return event.lastPayload?.title ?? notificationTypeLabel(event.type);
}

function HistoryRow({
  event,
  now,
}: {
  event: SafeNotificationEvent;
  now: number;
}) {
  const message = event.lastPayload?.message;
  return (
    <li className="grid min-h-11 grid-cols-[0.5rem_minmax(0,1fr)_auto] items-center gap-x-3 py-2 sm:grid-cols-[0.5rem_minmax(0,1fr)_5rem_3.5rem]">
      <span
        role="img"
        aria-label={SEVERITY_LABEL[event.severity]}
        className={cn("size-1.5 rounded-full", SEVERITY_DOT[event.severity])}
      />
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-[13px] text-accent-strong">
          {eventTitle(event)}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <span className="shrink-0">{notificationTypeLabel(event.type)}</span>
          {message ? (
            <>
              <span aria-hidden className="text-muted-foreground/50">
                ·
              </span>
              <span className="truncate">{message}</span>
            </>
          ) : null}
        </span>
      </div>
      <span
        className="hidden text-right text-xs tabular-nums text-muted-foreground sm:block"
        title={`${event.sendCount} sent · ${event.suppressedCount} suppressed`}
      >
        {event.sendCount === 0 ? (
          <span className="text-muted-foreground/70">not sent</span>
        ) : (
          `${event.sendCount} sent`
        )}
        {event.suppressedCount > 0 ? (
          <span className="text-muted-foreground/70">
            {" "}
            +{event.suppressedCount}
          </span>
        ) : null}
      </span>
      <span
        className="text-right text-xs tabular-nums text-muted-foreground"
        title={new Date(event.lastSeenAt).toLocaleString()}
      >
        {shortAge(event.lastSeenAt, now)}
      </span>
    </li>
  );
}

function History() {
  const history = useQuery(notificationHistoryQuery, SINGLE, {
    intervalMs: 30_000,
  });
  const url = useUrlState();
  const now = useNow();
  const [limit, setLimit] = useState(HISTORY_PAGE);
  const query = url.get("hq");
  const groupsSelected = url.getAll("hgroup");
  const severities = url.getAll("hseverity");
  const events = history.data ?? [];
  const groups = matrixGroups();
  const filtered = events.filter((event) => {
    const group = groupOfType(event.type)?.id ?? "test";
    return (
      matchesQuery(query, [
        eventTitle(event),
        event.lastPayload?.message,
        event.type,
        notificationTypeLabel(event.type),
      ]) &&
      (groupsSelected.length === 0 || groupsSelected.includes(group)) &&
      (severities.length === 0 || severities.includes(event.severity))
    );
  });
  const shown = filtered.slice(0, limit);

  return (
    <Section
      title="History"
      count={
        history.data
          ? filtered.length === events.length
            ? events.length
            : `${filtered.length}/${events.length}`
          : undefined
      }
    >
      {history.data && events.length > 0 ? (
        <FilterBar
          primary
          query={query}
          onQueryChange={(value) => {
            setLimit(HISTORY_PAGE);
            url.set({ hq: value });
          }}
          placeholder="Search history"
          facets={[
            {
              key: "group",
              label: "Type",
              selected: groupsSelected,
              onChange: (value) => url.set({ hgroup: value }),
              options: [
                ...groups.map((group) => ({
                  value: group.id,
                  label: group.label,
                  hint: events.filter(
                    (event) => groupOfType(event.type)?.id === group.id,
                  ).length,
                })),
                { value: "test", label: "Test sends" },
              ],
            },
            {
              key: "severity",
              label: "Severity",
              selected: severities,
              onChange: (value) => url.set({ hseverity: value }),
              options: (["error", "warn", "info"] as const).map((severity) => ({
                value: severity,
                label: SEVERITY_LABEL[severity],
                icon: (
                  <span
                    className={cn(
                      "size-1.5 rounded-full",
                      SEVERITY_DOT[severity],
                    )}
                  />
                ),
              })),
            },
          ]}
        />
      ) : null}
      {history.data ? (
        filtered.length === 0 ? (
          <EmptyState
            compact
            label={events.length === 0 ? "No notifications" : "No matches"}
          />
        ) : (
          <>
            <ul className="flex flex-col divide-y divide-border/60">
              {shown.map((event) => (
                <HistoryRow key={event.id} event={event} now={now} />
              ))}
            </ul>
            {filtered.length > shown.length ? (
              <div className="flex justify-center border-t pt-3">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setLimit((current) => current + HISTORY_PAGE)}
                >
                  Show {Math.min(HISTORY_PAGE, filtered.length - shown.length)}{" "}
                  more
                </Button>
              </div>
            ) : null}
          </>
        )
      ) : history.error ? (
        <LoadFailure
          error={history.error}
          unreachable={history.unreachable}
          onRetry={() => void history.reload()}
        />
      ) : (
        <ul className="flex flex-col divide-y divide-border/60">
          {[62, 48, 70, 40, 55].map((width) => (
            <li key={width} className="flex h-11 items-center gap-3">
              <Skeleton className="size-1.5 rounded-full" />
              <Skeleton className="h-3" style={{ width: `${width}%` }} />
              <Skeleton className="ml-auto h-3 w-8" />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function NotificationsSettings() {
  const preferences = useQuery(notificationPreferencesQuery, SINGLE);
  const channels = useQuery(notificationChannelsQuery, SINGLE);
  const matrix = preferences.data ?? null;

  return (
    <>
      <Channels matrix={matrix} />
      {matrix ? (
        <Preferences server={matrix} channels={channels.data ?? null} />
      ) : preferences.error ? (
        <Section title="Preferences">
          <LoadFailure
            error={preferences.error}
            unreachable={preferences.unreachable}
            onRetry={() => void preferences.reload()}
          />
        </Section>
      ) : (
        <Section title="Preferences">
          <MatrixSkeleton />
        </Section>
      )}
      <History />
    </>
  );
}
