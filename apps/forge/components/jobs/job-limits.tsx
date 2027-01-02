"use client";

import { InlineEdit } from "@repo/console/inline-edit";
import { Facts } from "@repo/console/page";
import {
  type HostJob,
  isHostJobActive,
  type UpdateHostJobInput,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Switch } from "@repo/ui/switch";
import { useAction } from "@repo/vivado-ui/marks";
import { type ReactNode, useState } from "react";
import { hostJobs } from "@/lib/host-jobs";
import { checkLabel, checkLimit, checkProgressRule } from "@/lib/job-draft";
import { formatMinutes } from "@/lib/job-format";
import {
  ALL,
  invalidateJobs,
  jobQuery,
  jobsOverviewQuery,
} from "@/lib/queries";
import { useQuery } from "@/lib/query";
import { TextField } from "./fields";

async function update(job: HostJob, patch: UpdateHostJobInput): Promise<void> {
  jobQuery.prime(job.id, await hostJobs.update(job.id, patch));
  invalidateJobs();
}

type LimitField = "cpus" | "memoryGb" | "weight" | "timeoutMinutes";

const LIMIT_LABEL: Record<LimitField, string> = {
  cpus: "CPUs",
  memoryGb: "Memory",
  weight: "Weight",
  timeoutMinutes: "Timeout",
};

function limitText(job: HostJob, field: LimitField): string {
  return field === "timeoutMinutes"
    ? formatMinutes(job.timeoutMinutes)
    : String(job[field]);
}

function LimitEdit({ job, field }: { job: HostJob; field: LimitField }) {
  const overview = useQuery(jobsOverviewQuery, ALL);
  const text = limitText(job, field);
  const display = field === "memoryGb" ? `${text} GB` : text;
  if (!isHostJobActive(job.status)) return <>{display}</>;
  const fits =
    field === "cpus" || field === "memoryGb"
      ? overview.data?.[field].total
      : undefined;
  return (
    <InlineEdit
      label={LIMIT_LABEL[field]}
      value={text}
      display={display}
      inputMode={field === "timeoutMinutes" ? "text" : "numeric"}
      className="max-w-40 tabular-nums"
      validate={(draft) => {
        const checked = checkLimit(field, draft, fits);
        return "issue" in checked ? checked.issue : null;
      }}
      onCommit={async (draft) => {
        const checked = checkLimit(field, draft, fits);
        if ("value" in checked) await update(job, { [field]: checked.value });
      }}
    />
  );
}

export function LabelEdit({
  job,
  children,
  className,
}: {
  job: HostJob;
  children?: ReactNode;
  className?: string;
}) {
  if (!isHostJobActive(job.status)) return <>{children ?? job.label ?? "—"}</>;
  return (
    <InlineEdit
      label="Label"
      value={job.label ?? ""}
      display={children}
      className={className}
      validate={(draft) => {
        const checked = checkLabel(draft);
        return "issue" in checked ? checked.issue : null;
      }}
      onCommit={async (draft) => {
        const checked = checkLabel(draft);
        if ("label" in checked) await update(job, { label: checked.label });
      }}
    />
  );
}

function RuleEdit({ job }: { job: HostJob }) {
  const rule = job.progressRule;
  const [draft, setDraft] = useState<{
    template: string;
    total: string;
  } | null>(null);
  const { pending, run } = useAction();
  const text = rule ? (
    <span className="font-mono text-xs">
      {rule.template}
      {rule.total === null ? null : (
        <span className="text-muted-foreground"> of {rule.total}</span>
      )}
    </span>
  ) : (
    "—"
  );
  if (!isHostJobActive(job.status)) return <>{text}</>;
  if (!draft) {
    return (
      <button
        type="button"
        aria-label="Edit progress"
        onClick={() =>
          setDraft({
            template: rule?.template ?? "",
            total: rule?.total ? String(rule.total) : "",
          })
        }
        className="-mx-1.5 min-h-7 max-w-full truncate rounded-md px-1.5 text-left transition-colors hover:bg-surface focus-visible:bg-surface focus-visible:outline-none"
      >
        {text}
      </button>
    );
  }
  const checked = checkProgressRule(draft.template, draft.total);
  const issues = "issues" in checked ? checked.issues : {};
  return (
    <form
      className="flex flex-col gap-2 py-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (!("rule" in checked) || pending) return;
        void run(async () => {
          await update(job, { progressRule: checked.rule });
          setDraft(null);
        });
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") setDraft(null);
      }}
    >
      <div className="grid max-w-xl gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]">
        <TextField
          label="Line"
          mono
          placeholder="step {done}/{total}"
          value={draft.template}
          issue={issues.template}
          onChange={(template) => setDraft({ ...draft, template })}
        />
        <TextField
          label="Total"
          inputMode="decimal"
          value={draft.total}
          issue={issues.total}
          onChange={(total) => setDraft({ ...draft, total })}
        />
      </div>
      <div className="flex gap-1">
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={!("rule" in checked) || pending}
        >
          Save
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => setDraft(null)}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

function ResumeEdit({ job }: { job: HostJob }) {
  const { pending, run } = useAction();
  if (!isHostJobActive(job.status)) return <>{job.resume ? "Yes" : "No"}</>;
  return (
    <Switch
      size="sm"
      checked={job.resume}
      disabled={pending}
      aria-label="Resume after reboot"
      onCheckedChange={(resume) => void run(() => update(job, { resume }))}
    />
  );
}

/** What the job may use and is called; editable until it ends. */
export function JobSettings({ job }: { job: HostJob }) {
  const limit = (field: LimitField) => ({
    label: LIMIT_LABEL[field],
    value: <LimitEdit job={job} field={field} />,
  });
  return (
    <Facts
      items={[
        { label: "Label", value: <LabelEdit job={job} /> },
        limit("cpus"),
        limit("memoryGb"),
        limit("weight"),
        limit("timeoutMinutes"),
        { label: "Progress", value: <RuleEdit job={job} /> },
        { label: "Resume after reboot", value: <ResumeEdit job={job} /> },
      ]}
    />
  );
}

export { LimitEdit };
