"use client";

import { InlineEdit } from "@repo/console/inline-edit";
import {
  ConsolePage,
  ConsoleSection,
  ConsoleTitle,
  Facts,
  LoadFailure,
} from "@repo/console/page";
import { Skeleton } from "@repo/ui/skeleton";
import { Switch } from "@repo/ui/switch";
import { Trash2 } from "lucide-react";
import { useParams, useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { ArmedButton } from "@/components/armed-button";
import { Ago, MetaList } from "@/components/marks";
import { RunNowButton, updateTask } from "@/components/tasks/actions";
import { ConfigFields } from "@/components/tasks/config-fields";
import { RunList } from "@/components/tasks/run-list";
import { CronEditor } from "@/components/tasks/schedule-editor";
import { api, errorMessage } from "@/lib/api";
import { ALL, taskQuery, tasksQuery, tieringQuery } from "@/lib/queries";
import { useQuery } from "@/lib/query";
import { formatFireUtc } from "@/lib/schedule";
import {
  type ConfigDraft,
  checkTaskConfig,
  draftFromConfig,
  TASK_TYPE_META,
  withConfigValue,
} from "@/lib/tasks";

function TaskSkeleton() {
  return (
    <ConsolePage width="narrow" className="gap-8">
      <Skeleton className="h-4 w-24" />
      <Skeleton className="h-9 w-72" />
      <Skeleton className="h-40 w-full" />
      <Skeleton className="h-64 w-full" />
    </ConsolePage>
  );
}

function EnabledToggle({
  enabled,
  onChange,
}: {
  enabled: boolean;
  onChange: (enabled: boolean) => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const id = useId();
  return (
    <span className="mr-1 flex h-7 items-center gap-2 text-xs text-muted-foreground">
      <Switch
        id={id}
        checked={enabled}
        disabled={pending}
        onCheckedChange={(next) => {
          setPending(true);
          void onChange(next)
            .catch(() => {})
            .finally(() => setPending(false));
        }}
      />
      <label htmlFor={id} className="sr-only sm:not-sr-only">
        {enabled ? "Enabled" : "Disabled"}
      </label>
    </span>
  );
}

export default function TaskPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const task = useQuery(taskQuery, id, { intervalMs: 30_000 });
  const tiering = useQuery(
    tieringQuery,
    task.data?.type === "tiering_pass" ? ALL : null,
  );
  const [active, setActive] = useState(false);
  const wasActive = useRef(false);
  const knownRuns = useRef<number | null>(null);
  const configWrites = useRef<Promise<unknown>>(Promise.resolve());

  const current = task.data;
  if (!current) {
    if (task.loading) return <TaskSkeleton />;
    return (
      <ConsolePage width="narrow">
        <LoadFailure
          error={task.status === 404 ? "Task not found" : task.error}
          onRetry={task.status === 404 ? undefined : () => void task.reload()}
        />
      </ConsolePage>
    );
  }

  const meta = TASK_TYPE_META[current.type];
  const draft: ConfigDraft = draftFromConfig(current.config);
  const defaults = tiering.data?.defaults;
  const fallbacks: ConfigDraft = defaults
    ? {
        ssdStoragePath: defaults.ssdStoragePath,
        hddStoragePath: defaults.hddStoragePath,
        highWatermarkPercent: defaults.highWatermarkPercent,
        targetWatermarkPercent: defaults.targetWatermarkPercent,
        minAgeDays: defaults.minAgeDays,
        minSizeBytes: defaults.minSizeBytes,
        batchCap: defaults.batchCap,
      }
    : {};

  const remove = async () => {
    try {
      await api.tasks.remove(current.id);
      toast.success(`Deleted ${current.name}`);
      tasksQuery.invalidate();
      router.push("/operations");
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  return (
    <ConsolePage width="narrow" className="gap-10">
      <ConsoleTitle
        crumbs={[{ href: "/operations", label: "Tasks" }]}
        title={current.name}
        actions={
          <>
            <EnabledToggle
              enabled={current.enabled}
              onChange={async (enabled) => {
                await updateTask(current, { enabled });
              }}
            />
            <RunNowButton task={current} active={active} />
            <ArmedButton
              label="Delete"
              armedLabel="Confirm delete"
              icon={<Trash2 />}
              disabled={active}
              compact
              onConfirm={remove}
            />
          </>
        }
        meta={
          <MetaList
            items={[
              <span key="type">{meta.label}</span>,
              <span key="id">{current.type}</span>,
              current.enabled && current.nextRunAt ? (
                <span key="next">
                  next{" "}
                  <time dateTime={current.nextRunAt}>
                    {formatFireUtc(new Date(current.nextRunAt))} UTC
                  </time>
                </span>
              ) : !current.enabled ? (
                <span key="paused" className="text-status-warning">
                  paused
                </span>
              ) : null,
              <span key="updated">
                updated <Ago value={current.updatedAt} suffix />
              </span>,
            ]}
          />
        }
      />

      <ConsoleSection label="Schedule">
        <Facts
          items={[
            {
              label: "Cron (UTC)",
              value: (
                <CronEditor
                  cron={current.cronExpression ?? ""}
                  onCommit={async (cronExpression) => {
                    await updateTask(current, {
                      cronExpression,
                      scheduledAt: null,
                    });
                  }}
                />
              ),
            },
            ...(current.scheduledAt && !current.cronExpression
              ? [
                  {
                    label: "Once at",
                    value: (
                      <span className="font-mono text-xs">
                        {new Date(current.scheduledAt).toLocaleString()}
                      </span>
                    ),
                  },
                ]
              : []),
          ]}
        />
      </ConsoleSection>

      <ConsoleSection label="Settings">
        <ConfigFields
          type={current.type}
          draft={draft}
          fallbacks={fallbacks}
          leading={[
            {
              label: "Name",
              value: (
                <InlineEdit
                  label="Name"
                  value={current.name}
                  validate={(text) => (text.trim() ? null : "Required")}
                  onCommit={async (name) => {
                    await updateTask(current, { name: name.trim() });
                  }}
                />
              ),
            },
          ]}
          onCommit={(key, value) => {
            const write = configWrites.current
              .catch(() => {})
              .then(async () => {
                const latest = taskQuery.snapshot(current.id).data ?? current;
                const check = checkTaskConfig(
                  latest.type,
                  withConfigValue(draftFromConfig(latest.config), key, value),
                );
                if (!check.ok) {
                  throw new Error(
                    check.issues[key] ?? Object.values(check.issues)[0],
                  );
                }
                await updateTask(latest, { config: check.config });
              });
            configWrites.current = write;
            return write;
          }}
        />
      </ConsoleSection>

      <ConsoleSection label="Runs">
        <RunList
          taskId={current.id}
          onActiveChange={(next, runs) => {
            setActive(next);
            const finished = wasActive.current && !next;
            const startedAndEnded =
              knownRuns.current !== null && runs > knownRuns.current && !next;
            if (finished || startedAndEnded) {
              void task.reload();
              tasksQuery.invalidate();
            }
            wasActive.current = next;
            knownRuns.current = runs;
          }}
        />
      </ConsoleSection>
    </ConsolePage>
  );
}
