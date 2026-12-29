"use client";

import {
  createVivadoJobInputSchema,
  VIVADO_DEFAULT_TIMEOUT_MINUTES,
  VIVADO_FLOWS,
  type VivadoFlow,
  type VivadoJob,
  type VivadoProject,
  type VivadoProjectFiles,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Checkbox } from "@repo/ui/checkbox";
import { Input } from "@repo/ui/input";
import { cn } from "@repo/ui/utils";
import { Loader2, Play } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { toast } from "sonner";
import {
  defaultFlow,
  designBlocker,
  runBlocker,
  withOnlyCandidates,
} from "./design";
import { useVivado } from "./host";
import { FLOW_LABEL } from "./jobs";
import { useAction } from "./marks";
import {
  ALL,
  IDLE_MS,
  invalidateJobs,
  overviewQuery,
  useVivadoQuery,
} from "./query";

export function RunBar({
  project,
  files,
  settled,
}: {
  project: VivadoProject;
  files: VivadoProjectFiles | undefined;
  /** Resolves once every design edit has been saved. */
  settled: () => Promise<void>;
}) {
  const { client, routes } = useVivado();
  const router = useRouter();
  const overview = useVivadoQuery(overviewQuery, ALL, { interval: IDLE_MS });
  const { pending, run } = useAction();
  const [picked, setPicked] = useState<VivadoFlow | null>(null);
  const [label, setLabel] = useState("");
  const [next, setNext] = useState(false);
  const [timeout, setTimeoutText] = useState(
    String(VIVADO_DEFAULT_TIMEOUT_MINUTES),
  );
  const nextId = useId();
  const timeoutId = useId();
  const reasonId = useId();

  const design = withOnlyCandidates(project.design, files);
  const flow = picked ?? defaultFlow(design, project.lastJob?.flow ?? null);
  const blocker = runBlocker(design, flow, overview.data);
  const input = createVivadoJobInputSchema.safeParse({
    projectId: project.id,
    flow,
    label: label.trim() || undefined,
    next,
    timeoutMinutes: /^\d+$/.test(timeout.trim()) ? Number(timeout) : Number.NaN,
  });
  const invalid = new Set(
    input.success ? [] : input.error.issues.map((issue) => issue.path[0]),
  );
  const reason =
    blocker ??
    (invalid.has("timeoutMinutes")
      ? "Timeout 1–2880 min"
      : invalid.has("label")
        ? "Label too long"
        : null);
  const busy =
    overview.data !== undefined &&
    (overview.data.queue.running !== null || overview.data.queue.queued > 0);

  const submit = () =>
    run(async () => {
      if (!input.success) return;
      await settled();
      const job = await client.post<VivadoJob>("jobs", input.data);
      invalidateJobs(client);
      setLabel("");
      setNext(false);
      toast.success(`${FLOW_LABEL[flow]} queued`, {
        action: {
          label: "Open",
          onClick: () => router.push(routes.job(job.id)),
        },
      });
    });

  return (
    <form
      aria-label="Run"
      onSubmit={(event) => {
        event.preventDefault();
        if (!reason && !pending) void submit();
      }}
      className="flex flex-wrap items-center gap-x-3 gap-y-2"
    >
      <div
        role="radiogroup"
        aria-label="Flow"
        className="flex flex-wrap items-center gap-0.5"
      >
        {VIVADO_FLOWS.map((option) => {
          const blocked = designBlocker(design, option);
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={option === flow}
              title={blocked ?? undefined}
              onClick={() => setPicked(option)}
              className={cn(
                "h-8 shrink-0 rounded-md px-2.5 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                option === flow
                  ? "bg-surface font-medium text-accent-strong dark:bg-muted"
                  : "text-muted-foreground hover:bg-surface/60 hover:text-accent-strong",
                blocked && "opacity-50",
              )}
            >
              {FLOW_LABEL[option]}
            </button>
          );
        })}
      </div>
      <Input
        value={label}
        maxLength={120}
        placeholder="Label"
        aria-label="Label"
        onChange={(event) => setLabel(event.target.value)}
        className="w-full text-accent-strong placeholder:text-muted-foreground/60 sm:w-48"
      />
      <label
        htmlFor={timeoutId}
        className="flex items-center gap-1.5 text-xs text-muted-foreground"
      >
        <Input
          id={timeoutId}
          value={timeout}
          inputMode="numeric"
          aria-label="Timeout in minutes"
          aria-invalid={invalid.has("timeoutMinutes") || undefined}
          onChange={(event) => setTimeoutText(event.target.value)}
          className="w-16 text-right text-accent-strong tabular-nums"
        />
        min
      </label>
      {busy ? (
        <label
          htmlFor={nextId}
          className="flex h-8 items-center gap-1.5 text-xs text-muted-foreground"
        >
          <Checkbox
            id={nextId}
            checked={next}
            onCheckedChange={(checked) => setNext(checked === true)}
          />
          Next
        </label>
      ) : null}
      <Button
        type="submit"
        disabled={pending || reason !== null}
        aria-describedby={reason ? reasonId : undefined}
      >
        {pending ? <Loader2 className="animate-spin" /> : <Play />}
        Run
      </Button>
      {reason ? (
        <span id={reasonId} className="text-xs text-status-critical">
          {reason}
        </span>
      ) : null}
    </form>
  );
}
