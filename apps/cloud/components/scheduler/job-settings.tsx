"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import { Button } from "@repo/ui/button";
import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from "react";
import {
  ConflictError,
  usePlan,
  useResourceEdit,
} from "@/components/resource/edit-context";
import { canApply, DiffLine, PlanView } from "@/components/resource/plan-view";
import { diffValues } from "@/lib/console/diff";
import {
  changedKeys,
  draftFromProperties,
  type JobDraft,
  type JobIssues,
  type JobResource,
  jobIssues,
  propertiesFromDraft,
  savedWritable,
} from "@/lib/console/job-model";
import type { SettingsSectionId } from "@/lib/console/settings-sections";
import {
  ExecutionFields,
  type JobFieldProps,
  NotifyFields,
  type RowComponent,
  ScheduleFields,
  TargetFields,
  useGroupSites,
} from "./job-fields";

interface JobDraftValue {
  draft: JobDraft;
  onChange: (patch: Partial<JobDraft>) => void;
  issues: JobIssues;
  group: string;
  disabled: boolean;
}

const JobDraftContext = createContext<JobDraftValue | null>(null);

const SettingsRow: RowComponent = ({
  label,
  htmlFor,
  issue,
  note,
  children,
}) => (
  <div className="grid min-h-11 grid-cols-1 items-start gap-x-8 gap-y-1 border-b border-border/60 py-2 last:border-b-0 sm:grid-cols-[minmax(10rem,15rem)_minmax(0,1fr)]">
    <label
      htmlFor={htmlFor}
      className="flex min-h-8 items-center text-[13px] text-foreground"
    >
      {label}
    </label>
    <div className="flex min-w-0 flex-col justify-center gap-1">
      {children}
      {issue ? (
        <p role="alert" className="text-xs text-status-critical">
          {issue}
        </p>
      ) : note ? (
        <p className="text-xs text-muted-foreground">{note}</p>
      ) : null}
    </div>
  </div>
);

function useFieldProps(): JobFieldProps {
  const value = useContext(JobDraftContext);
  if (!value) throw new Error("job section outside JobSettings");
  return { ...value, row: SettingsRow };
}

/** The job's own Settings sections, all editing one draft. */
export function JobSection({ id }: { id: SettingsSectionId }) {
  const props = useFieldProps();
  const body =
    id === "schedule" ? (
      <ScheduleFields {...props} />
    ) : id === "target" ? (
      <TargetFields {...props} />
    ) : id === "execution" ? (
      <ExecutionFields {...props} />
    ) : id === "notifications" ? (
      <NotifyFields {...props} />
    ) : null;
  return <div className="flex flex-col">{body}</div>;
}

/**
 * Holds the job's draft across Settings sections, so moving between Schedule
 * and Target keeps edits, and pins the diff tray under them: what changed,
 * the what-if, then Apply with `If-Match`.
 */
export function JobSettings({
  job,
  children,
}: {
  job: JobResource;
  children: ReactNode;
}) {
  const { writer, apply } = useResourceEdit();
  const { sites, loading } = useGroupSites(job.group);
  const [draft, setDraft] = useState<JobDraft | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const base = useMemo(() => draftFromProperties(job.properties), [job]);
  const saved = useMemo(() => savedWritable(job.properties), [job]);
  const current = draft ?? base;
  const issues = jobIssues(
    current,
    loading ? null : sites.map((site) => site.name),
  );
  const next = propertiesFromDraft(current);
  const changed = changedKeys(saved, next);
  const dirty = Object.keys(changed).length > 0;
  const valid = Object.keys(issues).length === 0;
  const diffs = diffValues(saved, next, "properties");
  const plan = usePlan(writer, dirty && valid ? { properties: changed } : null);

  const discard = () => {
    setDraft(null);
    setFailure(null);
    setExpanded(false);
  };

  const applyChanges = async () => {
    setPending(true);
    setFailure(null);
    try {
      await apply({ properties: changed });
      discard();
    } catch (error) {
      if (!(error instanceof ConflictError)) setFailure(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  const count = (kind: "add" | "change" | "remove") =>
    diffs.filter((diff) => diff.kind === kind).length;

  return (
    <JobDraftContext.Provider
      value={{
        draft: current,
        onChange: (patch) => setDraft({ ...current, ...patch }),
        issues,
        group: job.group,
        disabled: !writer || pending,
      }}
    >
      {children}
      {dirty ? (
        <div className="sticky bottom-0 z-10 border-t bg-background/95 py-3 backdrop-blur">
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <button
                type="button"
                onClick={() => setExpanded(!expanded)}
                aria-expanded={expanded}
                className="flex items-center gap-3 font-mono text-xs tabular-nums"
              >
                <span className="text-status-good">+{count("add")}</span>
                <span className="text-status-info">~{count("change")}</span>
                <span className="text-status-critical">−{count("remove")}</span>
                <span className="font-sans text-muted-foreground underline-offset-2 hover:underline">
                  {expanded ? "Hide" : "Changes"}
                </span>
              </button>
              <div className="min-w-0 flex-1">
                {valid ? (
                  <PlanView state={plan} hideDiffs />
                ) : (
                  <p className="text-xs text-status-critical">
                    {Object.keys(issues).length} invalid
                  </p>
                )}
              </div>
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  onClick={discard}
                >
                  Discard
                </Button>
                <Button
                  size="sm"
                  disabled={!valid || !canApply(plan) || pending}
                  onClick={() => void applyChanges()}
                >
                  Apply
                </Button>
              </div>
            </div>
            {expanded ? (
              <ul className="flex max-h-60 flex-col overflow-y-auto">
                {diffs.map((diff) => (
                  <DiffLine key={diff.path} diff={diff} />
                ))}
              </ul>
            ) : null}
            {failure ? (
              <p role="alert" className="text-xs text-status-critical">
                {failure}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </JobDraftContext.Provider>
  );
}
