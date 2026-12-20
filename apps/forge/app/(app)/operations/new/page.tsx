"use client";

import { Combobox, ComboboxList } from "@repo/console/combobox";
import { InlineEdit } from "@repo/console/inline-edit";
import {
  ConsolePage,
  ConsoleSection,
  ConsoleTitle,
  Facts,
} from "@repo/console/page";
import { useUrlState } from "@repo/console/use-url-state";
import type { TaskType } from "@repo/schemas/cloud";
import { parseCron } from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { Skeleton } from "@repo/ui/skeleton";
import { ChevronDown, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { Suspense, useState } from "react";
import { toast } from "sonner";
import { ConfigFields } from "@/components/tasks/config-fields";
import { CronEditor } from "@/components/tasks/schedule-editor";
import { api, errorMessage } from "@/lib/api";
import { ALL, tasksQuery, tieringQuery } from "@/lib/queries";
import { useQuery } from "@/lib/query";
import {
  type ConfigDraft,
  checkTaskConfig,
  defaultTaskConfig,
  isTaskType,
  ORDERED_TASK_TYPES,
  suggestTaskName,
  TASK_TYPE_META,
  taskConfigFields,
  withConfigValue,
} from "@/lib/tasks";

const TYPE_OPTIONS = ORDERED_TASK_TYPES.map((type) => ({
  value: type,
  label: TASK_TYPE_META[type].label,
  group: TASK_TYPE_META[type].group,
  keywords: [type, type.replaceAll("_", " ")],
  hint: <span className="font-mono text-[11px]">{type}</span>,
}));

function TypePicker({ onPick }: { onPick: (type: TaskType) => void }) {
  return (
    <ConsolePage width="narrow" className="gap-6">
      <ConsoleTitle
        crumbs={[{ href: "/operations", label: "Tasks" }]}
        title="New task"
      />
      <div className="max-w-xl border-y border-border/60">
        <ComboboxList
          options={TYPE_OPTIONS}
          onSelect={(value) => {
            if (isTaskType(value)) onPick(value);
          }}
          placeholder="Task type"
          listClassName="max-h-[min(32rem,60vh)]"
        />
      </div>
    </ConsolePage>
  );
}

/** Mounted per type, so switching type starts a fresh form. */
function TaskForm({
  type,
  onTypeChange,
}: {
  type: TaskType;
  onTypeChange: (type: TaskType) => void;
}) {
  const router = useRouter();
  const tasks = useQuery(tasksQuery, ALL);
  const tiering = useQuery(tieringQuery, type === "tiering_pass" ? ALL : null);
  const defaults = tiering.data?.defaults;
  const prefill: ConfigDraft | undefined = defaults
    ? {
        ssdStoragePath: defaults.ssdStoragePath,
        hddStoragePath: defaults.hddStoragePath,
      }
    : undefined;
  const [draft, setDraft] = useState<ConfigDraft>(() =>
    defaultTaskConfig(type),
  );
  const [name, setName] = useState<string | null>(null);
  const [cron, setCron] = useState(TASK_TYPE_META[type].cron);
  const [creating, setCreating] = useState(false);

  const taken = (tasks.data?.tasks ?? []).map((task) => task.name);
  const resolvedName = name ?? suggestTaskName(type, taken);
  // The tiering paths arrive after the first render; unset ones take them.
  const effective: ConfigDraft =
    prefill === undefined
      ? draft
      : {
          ...(draft.ssdStoragePath === undefined
            ? { ssdStoragePath: prefill.ssdStoragePath }
            : {}),
          ...(draft.hddStoragePath === undefined
            ? { hddStoragePath: prefill.hddStoragePath }
            : {}),
          ...draft,
        };
  const check = checkTaskConfig(type, effective);
  const cronOk = parseCron(cron).ok;
  const labels = new Map<string, string>(
    taskConfigFields(type).map((field) => [field.key, field.label]),
  );
  const issues = check.ok
    ? []
    : Object.entries(check.issues).map(([key, message]) => ({
        key,
        label: labels.get(key) ?? key,
        message,
      }));
  const ready = check.ok && cronOk && resolvedName.trim() !== "";

  const create = async () => {
    if (!check.ok || !ready) return;
    setCreating(true);
    try {
      const task = await api.tasks.create({
        name: resolvedName.trim(),
        type,
        cronExpression: cron,
        config: check.config,
      });
      tasksQuery.invalidate();
      toast.success(`Created ${task.name}`);
      router.push(`/operations/${task.id}`);
    } catch (error) {
      toast.error(errorMessage(error));
      setCreating(false);
    }
  };

  return (
    <ConsolePage width="narrow" className="gap-10">
      <ConsoleTitle
        crumbs={[{ href: "/operations", label: "Tasks" }]}
        title={`New ${TASK_TYPE_META[type].label}`}
        meta={
          <>
            <span>{TASK_TYPE_META[type].group}</span>
            <span aria-hidden className="text-border">
              ·
            </span>
            <span>{type}</span>
          </>
        }
      />

      <ConsoleSection label="Task">
        <Facts
          items={[
            {
              label: "Type",
              value: (
                <Combobox
                  options={TYPE_OPTIONS}
                  value={[type]}
                  onChange={([next]) => {
                    if (
                      !creating &&
                      next &&
                      isTaskType(next) &&
                      next !== type
                    ) {
                      onTypeChange(next);
                    }
                  }}
                  placeholder="Task type"
                  contentClassName="w-80"
                  trigger={
                    <button
                      type="button"
                      disabled={creating}
                      className="-mx-1.5 inline-flex min-h-7 items-center gap-1.5 rounded-md px-1.5 text-[13px] text-accent-strong transition-colors hover:bg-surface"
                    >
                      {TASK_TYPE_META[type].label}
                      <ChevronDown className="size-3 opacity-60" />
                    </button>
                  }
                />
              ),
            },
            {
              label: "Name",
              value: (
                <InlineEdit
                  label="Name"
                  value={resolvedName}
                  validate={(text) => (text.trim() ? null : "Required")}
                  onCommit={async (next) => setName(next.trim())}
                />
              ),
            },
            {
              label: "Cron (UTC)",
              value: (
                <CronEditor
                  cron={cron}
                  onCommit={async (next) => setCron(next)}
                />
              ),
            },
          ]}
        />
      </ConsoleSection>

      <ConsoleSection label="Settings">
        <ConfigFields
          type={type}
          draft={effective}
          onCommit={async (key, value) => {
            setDraft(withConfigValue(effective, key, value));
          }}
        />
      </ConsoleSection>

      <div className="flex flex-wrap items-center gap-3 border-t pt-5">
        <Button disabled={!ready || creating} onClick={() => void create()}>
          {creating ? <Loader2 className="animate-spin" /> : null}
          Create task
        </Button>
        <Button
          variant="ghost"
          onClick={() => router.push("/operations")}
          disabled={creating}
        >
          Cancel
        </Button>
        {issues.length > 0 || !cronOk ? (
          <ul className="flex flex-col gap-0.5 text-xs text-status-critical">
            {!cronOk ? <li>Cron: invalid</li> : null}
            {issues.map((issue) => (
              <li key={issue.key}>
                {issue.key ? `${issue.label}: ` : ""}
                {issue.message}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </ConsolePage>
  );
}

function NewTask() {
  const url = useUrlState();
  const raw = url.get("type");
  const type = isTaskType(raw) ? raw : null;
  const pick = (next: TaskType) => url.set({ type: next }, true);
  if (!type) return <TypePicker onPick={pick} />;
  return <TaskForm key={type} type={type} onTypeChange={pick} />;
}

export default function NewTaskPage() {
  return (
    <Suspense
      fallback={
        <ConsolePage width="narrow">
          <Skeleton className="h-64 w-full" />
        </ConsolePage>
      }
    >
      <NewTask />
    </Suspense>
  );
}
