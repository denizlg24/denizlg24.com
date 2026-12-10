"use client";

import {
  formatResourceId,
  PLATFORM_API_PREFIX,
  type PlatformErrorDetail,
  SCHEDULER_JOB_TYPE,
  type Tags,
} from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { Kbd } from "@repo/ui/kbd";
import { Section, SectionLabel } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { Plus, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { ErrorBlock } from "@/components/console/code-block";
import { KindIcon } from "@/components/console/glyphs";
import { ConsolePage, LoadFailure } from "@/components/console/page";
import {
  newRow,
  rowsInvalid,
  rowsOf,
  type TagRow,
  TagRows,
  tagsOf,
} from "@/components/console/tag-rows";
import { useUrlState } from "@/components/console/use-url-state";
import {
  CheckMark,
  ChoiceInput,
  FieldRow,
  TextInput,
} from "@/components/create/controls";
import { RequestRail } from "@/components/create/request-rail";
import {
  detailOf,
  groupOptions,
  typeOptions,
} from "@/components/create/shared";
import {
  type PlanState,
  usePlan,
  useTrackedOperation,
} from "@/components/resource/edit-context";
import { OperationLine } from "@/components/resource/header";
import { canApply, PlanView } from "@/components/resource/plan-view";
import {
  createWriter,
  type ProposedChange,
} from "@/components/resource/writers";
import { tagVocabulary } from "@/lib/console/complete";
import { checkName, nameStem } from "@/lib/console/create-model";
import {
  type JobDraft,
  jobIssues,
  newJobDraft,
  propertiesFromDraft,
} from "@/lib/console/job-model";
import { groupHref, resourceHref } from "@/lib/console/routes";
import { resourceHcl } from "@/lib/console/terraform";
import type { WriteResult } from "@/lib/platform";
import {
  ALL,
  estateQuery,
  groupContentsQuery,
  groupsQuery,
} from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import {
  DstLine,
  ExecutionFields,
  NextFires,
  NotifyFields,
  ScheduleFields,
  TargetFields,
  useDstWarnings,
  useGroupSites,
} from "./job-fields";

type Phase =
  | { kind: "form" }
  | { kind: "applying" }
  | { kind: "tracking" }
  | { kind: "failed"; error: PlatformErrorDetail };

const NAME_MAX = 63;

/** `<site>-cron`, else `<stem>-cron`, then `-2`, `-3`, … while taken. */
function suggestJobName(
  site: string,
  group: string,
  tags: Readonly<Tags>,
  taken: ReadonlySet<string>,
): string {
  const base = `${site || nameStem(group, tags)}-cron`.slice(0, NAME_MAX);
  if (checkName(base, new Set()).status !== "ok") return "";
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${base.slice(0, NAME_MAX - String(n).length - 1)}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return "";
}

/** `/new?type=Deniz.Scheduler/jobs&group=…`: a job aimed at the group's first site. */
export function CreateJob({ group }: { group: string }) {
  const url = useUrlState();
  const router = useRouter();
  const groups = useQuery(groupsQuery, ALL);
  const estate = useQuery(estateQuery, ALL);
  const contents = useQuery(groupContentsQuery, group || null);
  const { sites, loading: sitesLoading } = useGroupSites(group);
  const tracked = useTrackedOperation();
  const [draftState, setDraft] = useState<JobDraft | null>(null);
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [rows, setRows] = useState<TagRow[] | null>(null);
  const [editingTag, setEditingTag] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "form" });
  const [submitted, setSubmitted] = useState<{
    id: string;
    name: string;
    change: ProposedChange;
    plan: PlanState;
  } | null>(null);

  const groupData = groups.data?.find((entry) => entry.name === group) ?? null;
  const groupTags: Tags = groupData?.tags ?? {};
  const draft = draftState ?? newJobDraft(sites[0]?.name ?? null);
  const onChange = (patch: Partial<JobDraft>) =>
    setDraft({ ...draft, ...patch });

  const taken = new Set(
    (contents.data?.resources ?? [])
      .filter((resource) => resource.type === SCHEDULER_JOB_TYPE)
      .map((resource) => resource.name),
  );
  const suggested = groupData
    ? suggestJobName(
        draft.kind === "url" ? "" : draft.site,
        group,
        groupTags,
        taken,
      )
    : "";
  const name = nameDraft ?? suggested;
  const nameCheck = checkName(name, taken);
  const tagRows = rows ?? rowsOf(groupTags);
  const tags = tagsOf(tagRows);
  const issues = jobIssues(
    draft,
    sitesLoading ? null : sites.map((site) => site.name),
  );
  const properties = propertiesFromDraft(draft);

  const id =
    groupData && nameCheck.status === "ok"
      ? formatResourceId({ group, type: SCHEDULER_JOB_TYPE, names: [name] })
      : null;
  const valid =
    id !== null && Object.keys(issues).length === 0 && !rowsInvalid(tagRows);
  const writer = useMemo(
    () => (id ? createWriter(SCHEDULER_JOB_TYPE, id) : null),
    [id],
  );
  const change: ProposedChange | null = valid ? { properties, tags } : null;
  const plan = usePlan(phase.kind === "form" ? writer : null, change);
  const ready = phase.kind === "form" && canApply(plan) && change !== null;
  const localWarnings = useDstWarnings(draft.expression, draft.timeZone);
  const warnings = plan.status === "ready" ? plan.plan.warnings : localWarnings;

  const vocabulary = tagVocabulary([
    ...(estate.data ?? []).map((resource) => resource.tags),
    ...(groups.data ?? []).map((entry) => entry.tags),
  ]);

  const operation = tracked.operation;
  const target = submitted?.id ?? null;
  useEffect(() => {
    if (operation?.status === "Succeeded" && target) {
      router.push(resourceHref(target) ?? groupHref(group));
    }
    if (operation?.status === "Failed" || operation?.status === "Canceled") {
      setPhase({
        kind: "failed",
        error: operation.error ?? {
          code: operation.status.toUpperCase(),
          message: `Operation ${operation.status.toLowerCase()}`,
        },
      });
    }
  }, [operation, target, router, group]);

  const landed = (created: string, result: WriteResult) => {
    if (result.kind === "accepted") {
      tracked.track(result.operation);
      setPhase({ kind: "tracking" });
      return;
    }
    estateQuery.invalidate(ALL);
    groupContentsQuery.invalidate(group);
    router.push(resourceHref(created) ?? groupHref(group));
  };

  const apply = async () => {
    if (!id || !change) return;
    const request = { id, name, change, plan };
    setSubmitted(request);
    setPhase({ kind: "applying" });
    try {
      landed(
        request.id,
        await createWriter(SCHEDULER_JOB_TYPE, request.id).apply(
          request.change,
          null,
        ),
      );
    } catch (error) {
      setPhase({ kind: "failed", error: detailOf(error) });
    }
  };

  useEffect(() => {
    if (!ready) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        void apply();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  if (groups.error && !groups.data) {
    return (
      <ConsolePage>
        <LoadFailure
          error={groups.error}
          unreachable={groups.unreachable}
          onRetry={() => void groups.reload()}
        />
      </ConsolePage>
    );
  }

  const path = id
    ? `${PLATFORM_API_PREFIX}${id}`
    : `${PLATFORM_API_PREFIX}/resourceGroups/${group || "{group}"}/providers/${SCHEDULER_JOB_TYPE}/${name || "{name}"}`;
  const hcl = resourceHcl({
    type: SCHEDULER_JOB_TYPE,
    group,
    name,
    tags,
    properties,
  });
  const busy = phase.kind !== "form";
  const loading = !groups.data || (group !== "" && !contents.data);
  const fieldProps = {
    draft,
    onChange,
    issues,
    group,
    row: FieldRow,
    disabled: busy,
  };

  return (
    <ConsolePage className="gap-8">
      <div className="grid gap-x-16 gap-y-10 xl:grid-cols-[minmax(0,40rem)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-9">
          <header className="flex flex-col gap-2">
            <div className="flex items-start gap-3">
              <KindIcon
                kind="scheduler"
                className="mt-2.5 size-5 text-muted-foreground"
              />
              <h1 className="min-w-0 font-calistoga text-3xl leading-tight break-words text-accent-strong">
                {busy && submitted ? submitted.name : "New job"}
              </h1>
            </div>
            <p className="pl-8 font-mono text-xs break-all text-muted-foreground">
              {(busy ? submitted?.id : id) ??
                path.slice(PLATFORM_API_PREFIX.length)}
            </p>
          </header>

          {phase.kind === "tracking" || phase.kind === "failed" ? (
            <section className="flex flex-col gap-4" aria-live="polite">
              {operation ? (
                <OperationLine
                  operation={operation}
                  onDismiss={() => {
                    tracked.dismiss();
                    setPhase({ kind: "form" });
                  }}
                />
              ) : null}
              {phase.kind === "failed" ? (
                <div className="flex flex-col gap-3 border-l-2 border-status-critical pl-3">
                  {operation ? null : <ErrorBlock error={phase.error} />}
                  <div className="flex items-center gap-1">
                    <Button size="sm" onClick={() => void apply()}>
                      <RotateCcw />
                      Retry
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        tracked.dismiss();
                        setPhase({ kind: "form" });
                      }}
                    >
                      Edit
                    </Button>
                  </div>
                </div>
              ) : null}
              {submitted ? (
                <PlanView state={submitted.plan} className="pt-2" />
              ) : null}
            </section>
          ) : (
            <>
              <Section title="Resource">
                <div className="flex flex-col gap-3.5">
                  <FieldRow label="Type" htmlFor="field-type">
                    <ChoiceInput
                      id="field-type"
                      value={SCHEDULER_JOB_TYPE}
                      options={typeOptions()}
                      searchPlaceholder="Type"
                      onChange={(next) => url.set({ type: next })}
                    />
                  </FieldRow>
                  <FieldRow
                    label="Group"
                    htmlFor="field-group"
                    issue={
                      group && groups.data && !groupData
                        ? "No such group"
                        : null
                    }
                  >
                    <ChoiceInput
                      id="field-group"
                      value={group}
                      options={groupOptions(groups.data ?? [])}
                      searchPlaceholder="Group"
                      placeholder="Choose a group"
                      onChange={(next) => {
                        setRows(null);
                        setDraft(null);
                        url.set({ group: next });
                      }}
                    />
                  </FieldRow>
                  <FieldRow
                    label="Name"
                    htmlFor="field-name"
                    issue={
                      nameCheck.status === "invalid" ? nameCheck.message : null
                    }
                  >
                    <div className="flex items-center gap-3">
                      <TextInput
                        id="field-name"
                        value={name}
                        onChange={(event) => setNameDraft(event.target.value)}
                        invalid={
                          nameCheck.status === "invalid" ||
                          nameCheck.status === "taken"
                        }
                        placeholder={suggested || "name"}
                        className="font-mono text-xs"
                      />
                      <span className="w-28 shrink-0">
                        {!groupData ? null : nameCheck.status === "ok" ? (
                          <CheckMark ok>free</CheckMark>
                        ) : nameCheck.status === "taken" ? (
                          <CheckMark ok={false}>taken</CheckMark>
                        ) : null}
                      </span>
                    </div>
                    {nameDraft !== null &&
                    suggested &&
                    nameDraft !== suggested ? (
                      <button
                        type="button"
                        onClick={() => setNameDraft(null)}
                        className="w-fit text-xs text-muted-foreground hover:text-accent-strong"
                      >
                        Use <span className="font-mono">{suggested}</span>
                      </button>
                    ) : null}
                  </FieldRow>
                </div>
              </Section>

              {loading ? (
                <div className="flex flex-col gap-4">
                  {Array.from({ length: 6 }, (_, index) => (
                    <Skeleton key={index} className="h-8" />
                  ))}
                </div>
              ) : (
                <>
                  <Section title="Schedule">
                    <div className="flex flex-col gap-3.5">
                      <ScheduleFields
                        {...fieldProps}
                        firesClassName="xl:hidden"
                      />
                    </div>
                  </Section>
                  <Section title="Target">
                    <div className="flex flex-col gap-3.5">
                      <TargetFields {...fieldProps} />
                    </div>
                  </Section>
                  <Section title="Execution">
                    <div className="flex flex-col gap-3.5">
                      <ExecutionFields {...fieldProps} />
                      <NotifyFields {...fieldProps} />
                    </div>
                  </Section>
                </>
              )}

              <Section
                title="Tags"
                count={Object.keys(tags).length}
                actions={
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-muted-foreground"
                    onClick={() => {
                      const row = newRow();
                      setRows([row, ...tagRows]);
                      setEditingTag(row.id);
                    }}
                  >
                    <Plus />
                    Add
                  </Button>
                }
              >
                <div className="pl-4">
                  <TagRows
                    rows={tagRows}
                    base={groupTags}
                    onChange={setRows}
                    editing={editingTag}
                    onEditingChange={setEditingTag}
                    vocabulary={vocabulary}
                  />
                </div>
              </Section>

              <Section title="Plan">
                {!valid || plan.status === "idle" ? (
                  <p className="text-xs text-muted-foreground">
                    {Object.keys(issues).length > 0
                      ? `${Object.keys(issues).length} ${Object.keys(issues).length === 1 ? "field" : "fields"} to fix`
                      : "—"}
                  </p>
                ) : (
                  <PlanView state={plan} />
                )}
                <div className="flex items-center gap-1 pt-1">
                  <Button
                    disabled={!ready}
                    onClick={() => void apply()}
                    className="gap-2"
                  >
                    Apply
                    <Kbd className="hidden h-4 bg-primary-foreground/15 text-[10px] text-primary-foreground sm:inline-flex">
                      ⌘↵
                    </Kbd>
                  </Button>
                  <Button variant="ghost" asChild>
                    <Link href={group ? groupHref(group) : "/"}>Cancel</Link>
                  </Button>
                </div>
              </Section>
            </>
          )}
          {phase.kind === "applying" ? (
            <p className="text-xs text-muted-foreground">Applying…</p>
          ) : null}
        </div>

        <aside aria-label="What-if" className="hidden min-w-0 xl:block">
          <div className="sticky top-28 flex flex-col gap-8">
            <section className="flex flex-col gap-3">
              <SectionLabel>Next fires</SectionLabel>
              <NextFires
                expression={draft.expression}
                timeZone={draft.timeZone}
              />
              <DstLine warnings={warnings} />
            </section>
            <RequestRail
              method="PUT"
              path={path}
              body={{ tags, properties }}
              hcl={hcl}
            />
          </div>
        </aside>
      </div>
    </ConsolePage>
  );
}
