import {
  type CreateHostJobInput,
  createHostJobInputSchema,
  type HostJob,
  type HostJobProgressRule,
  hostJobProgressRuleSchema,
  updateHostJobInputSchema,
} from "@repo/schemas/cloud";
import { formatMinutes, parseMinutes } from "./job-format";

/** The form as typed; numbers stay text until they are checked. */
export interface JobDraft {
  workspaceId: string;
  command: string;
  label: string;
  cpus: string;
  memoryGb: string;
  weight: string;
  timeout: string;
  interactive: boolean;
  resume: boolean;
  front: boolean;
  template: string;
  total: string;
}

export type DraftIssues = Partial<Record<keyof JobDraft, string>>;

/** What all running jobs together may hold. */
export interface JobPool {
  cpus: number;
  memoryGb: number;
}

const DEFAULTS = createHostJobInputSchema.parse({
  workspaceId: "default",
  command: "true",
});

export function emptyDraft(workspaceId = ""): JobDraft {
  return {
    workspaceId,
    command: "",
    label: "",
    cpus: String(DEFAULTS.cpus),
    memoryGb: String(DEFAULTS.memoryGb),
    weight: String(DEFAULTS.weight),
    timeout: formatMinutes(DEFAULTS.timeoutMinutes),
    interactive: DEFAULTS.interactive,
    resume: DEFAULTS.resume,
    front: DEFAULTS.front,
    template: "",
    total: "",
  };
}

export function draftFromJob(job: HostJob): JobDraft {
  return {
    workspaceId: job.workspaceId,
    command: job.command,
    label: job.label ?? "",
    cpus: String(job.cpus),
    memoryGb: String(job.memoryGb),
    weight: String(job.weight),
    timeout: formatMinutes(job.timeoutMinutes),
    interactive: job.interactive,
    resume: job.resume,
    front: false,
    template: job.progressRule?.template ?? "",
    total: job.progressRule?.total ? String(job.progressRule.total) : "",
  };
}

const INTEGER = /^\d+$/;

/** One numeric limit as typed; `fits` is the pool's size, when it is known. */
export function checkLimit(
  field: "cpus" | "memoryGb" | "weight" | "timeoutMinutes",
  text: string,
  fits?: number,
): { value: number } | { issue: string } {
  const trimmed = text.trim();
  if (trimmed === "") return { issue: "Required" };
  const value =
    field === "timeoutMinutes"
      ? parseMinutes(trimmed)
      : INTEGER.test(trimmed)
        ? Number(trimmed)
        : null;
  if (value === null) {
    return {
      issue:
        field === "timeoutMinutes" ? "Like 90m, 24h or 3d" : "Whole number",
    };
  }
  if (fits !== undefined && value > fits) {
    return { issue: `The pool has ${fits}` };
  }
  const result = updateHostJobInputSchema.shape[field].safeParse(value);
  if (!result.success) {
    return { issue: result.error.issues[0]?.message ?? "Invalid" };
  }
  return { value };
}

/** Null for no rule at all: both fields empty. */
export function checkProgressRule(
  template: string,
  total: string,
):
  | { rule: HostJobProgressRule | null }
  | { issues: Pick<DraftIssues, "template" | "total"> } {
  const count = total.trim();
  if (template === "") {
    return count === "" ? { rule: null } : { issues: { template: "Required" } };
  }
  if (count !== "" && !Number.isFinite(Number(count))) {
    return { issues: { total: "Number" } };
  }
  const result = hostJobProgressRuleSchema.safeParse({
    template,
    total: count === "" ? null : Number(count),
  });
  if (result.success) return { rule: result.data };
  const issues: Pick<DraftIssues, "template" | "total"> = {};
  for (const issue of result.error.issues) {
    const field = issue.path[0] === "template" ? "template" : "total";
    issues[field] ??= issue.message;
  }
  return { issues };
}

/** An empty label clears it. */
export function checkLabel(
  text: string,
): { label: string | null } | { issue: string } {
  const label = text.trim() === "" ? null : text;
  const result = updateHostJobInputSchema.shape.label.safeParse(label);
  return result.success
    ? { label: result.data ?? null }
    : { issue: result.error.issues[0]?.message ?? "Invalid" };
}

export function checkDraft(
  draft: JobDraft,
  pool: JobPool | null,
): { input: CreateHostJobInput } | { issues: DraftIssues } {
  const issues: DraftIssues = {};
  const limit = (
    field: "cpus" | "memoryGb" | "weight" | "timeout",
    fits?: number,
  ): number => {
    const checked = checkLimit(
      field === "timeout" ? "timeoutMinutes" : field,
      draft[field],
      fits,
    );
    if ("value" in checked) return checked.value;
    issues[field] = checked.issue;
    return 1;
  };
  const rule = checkProgressRule(draft.template, draft.total);
  if ("issues" in rule) Object.assign(issues, rule.issues);

  const input: CreateHostJobInput = {
    workspaceId: draft.workspaceId,
    command: draft.command,
    label: draft.label.trim() || undefined,
    cpus: limit("cpus", pool?.cpus),
    memoryGb: limit("memoryGb", pool?.memoryGb),
    weight: limit("weight"),
    timeoutMinutes: limit("timeout"),
    interactive: draft.interactive,
    resume: draft.resume,
    progressRule: "rule" in rule ? (rule.rule ?? undefined) : undefined,
    front: draft.front,
  };
  if (draft.workspaceId === "") issues.workspaceId = "Required";
  if (draft.command.trim() === "") issues.command = "Required";
  const result = createHostJobInputSchema.safeParse(input);
  if (!result.success) {
    for (const issue of result.error.issues) {
      const field = issue.path[0];
      if (field === "workspaceId" || field === "command" || field === "label") {
        issues[field] ??= issue.message;
      }
    }
  }
  return Object.keys(issues).length > 0 ? { issues } : { input };
}
