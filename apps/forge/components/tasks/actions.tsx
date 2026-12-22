"use client";

import type { SafeScheduledTask, UpdateTaskInput } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { Loader2, Play } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api, errorMessage } from "@/lib/api";
import { runsKey, taskQuery, taskRunsQuery, tasksQuery } from "@/lib/queries";
import { DISRUPTIVE_TASK_TYPES } from "@/lib/tasks";

/** Writes a task and refreshes every read of it. Throws after a toast. */
export async function updateTask(
  task: SafeScheduledTask,
  input: UpdateTaskInput,
): Promise<SafeScheduledTask> {
  try {
    const next = await api.tasks.update(task.id, input);
    taskQuery.prime(task.id, next);
    tasksQuery.invalidate();
    return next;
  } catch (error) {
    toast.error(errorMessage(error));
    throw error;
  }
}

export async function runTask(task: SafeScheduledTask): Promise<void> {
  try {
    await api.tasks.run(task.id);
    toast.success(`Running ${task.name}`);
  } catch (error) {
    toast.error(errorMessage(error));
  } finally {
    tasksQuery.invalidate();
    taskRunsQuery.invalidate(runsKey(task.id, 1));
  }
}

export function RunNowButton({
  task,
  active,
  compact = false,
  className,
}: {
  task: SafeScheduledTask;
  /** A run is pending or running already. */
  active: boolean;
  /** Icon only, for a table row. */
  compact?: boolean;
  className?: string;
}) {
  const [pending, setPending] = useState(false);
  const [armed, setArmed] = useState(false);
  const busy = pending || active;
  const disruptive = DISRUPTIVE_TASK_TYPES.has(task.type);
  const run = async () => {
    if (disruptive && !armed) {
      setArmed(true);
      return;
    }
    setArmed(false);
    setPending(true);
    try {
      await runTask(task);
    } finally {
      setPending(false);
    }
  };
  const icon = busy ? <Loader2 className="animate-spin" /> : <Play />;
  return compact ? (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={active ? `${task.name} is running` : `Run ${task.name}`}
      title={active ? "Running" : "Run now"}
      disabled={busy}
      onClick={() => void run()}
      onBlur={() => setArmed(false)}
      className={cn(
        "text-muted-foreground",
        armed && "bg-destructive text-white hover:bg-destructive",
        className,
      )}
    >
      {icon}
    </Button>
  ) : (
    <Button
      variant="outline"
      size="sm"
      disabled={busy}
      aria-label={active ? "Running" : armed ? "Confirm run" : "Run now"}
      onClick={() => void run()}
      onBlur={() => setArmed(false)}
      className={cn(armed && "bg-destructive text-white", className)}
    >
      {icon}
      <span className="hidden sm:inline">
        {active ? "Running" : armed ? "Confirm" : "Run now"}
      </span>
    </Button>
  );
}
