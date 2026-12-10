"use client";

import { DEFAULT_CPU_LIMIT, MIN_MEMORY_MB } from "@repo/schemas/cloud";
import {
  formatResourceId,
  PLATFORM_API_PREFIX,
  type PlatformErrorDetail,
  SCHEDULER_JOB_TYPE,
  type Tags,
} from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { Kbd } from "@repo/ui/kbd";
import { Section } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { Switch } from "@repo/ui/switch";
import { cn } from "@repo/ui/utils";
import { Plus, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { ErrorBlock } from "@/components/console/code-block";
import { HealthDot, KindIcon } from "@/components/console/glyphs";
import { ConsolePage, LoadFailure } from "@/components/console/page";
import { ResourceSliders } from "@/components/console/resource-sliders";
import { SuggestInput } from "@/components/console/suggest-input";
import {
  newRow,
  rowsInvalid,
  rowsOf,
  type TagRow,
  TagRows,
  tagsOf,
} from "@/components/console/tag-rows";
import { useUrlState } from "@/components/console/use-url-state";
import { NewChooser } from "@/components/import/new-chooser";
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
  retryWriter,
} from "@/components/resource/writers";
import { CreateJob } from "@/components/scheduler/create-job";
import { completeWhole, tagVocabulary } from "@/lib/console/complete";
import {
  buildProperties,
  type CreateField,
  createFields,
  type FieldValue,
} from "@/lib/console/create-fields";
import {
  CREATE_LABEL,
  type CreatableType,
  checkName,
  createIssues,
  isCreatableType,
  repositoryIssue,
  suggestName,
} from "@/lib/console/create-model";
import { summarizeGroups } from "@/lib/console/estate";
import { kindOf } from "@/lib/console/kinds";
import type { ResourceValues } from "@/lib/console/resource-scale";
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
import { CheckMark, ChoiceInput, FieldRow, TextInput } from "./controls";
import { CreateGroup } from "./create-group";
import { RequestRail } from "./request-rail";
import { detailOf, GROUP_TYPE, groupOptions, typeOptions } from "./shared";

/** `/new`: the type picker until a type is chosen, then its form. */
export function CreateView() {
  const url = useUrlState();
  const type = url.get("type");
  const group = url.get("group");

  if (type === GROUP_TYPE) return <CreateGroup />;
  if (type === SCHEDULER_JOB_TYPE)
    return <CreateJob key={group} group={group} />;
  if (!isCreatableType(type)) return <NewChooser group={group} />;
  return <CreateResource key={type} type={type} group={group} />;
}

function FieldControl({
  field,
  value,
  onChange,
  invalid,
}: {
  field: CreateField;
  value: FieldValue;
  onChange: (value: FieldValue) => void;
  invalid: boolean;
}) {
  const id = `field-${field.path}`;
  switch (field.kind) {
    case "toggle":
      return (
        <div className="flex h-8 items-center">
          <Switch
            id={id}
            checked={value === true}
            onCheckedChange={(checked) => onChange(checked)}
          />
        </div>
      );
    case "choice":
      return (
        <ChoiceInput
          id={id}
          value={typeof value === "string" ? value : ""}
          onChange={onChange}
          invalid={invalid}
          className={field.mono ? "font-mono text-xs" : undefined}
          options={field.choices.map((choice) => ({
            value: choice.value,
            label: choice.label,
            hint: choice.hint,
            disabled: choice.disabled,
          }))}
        />
      );
    case "suggest": {
      const choices = (field.choices ?? []).map((choice) => ({
        value: choice.value,
        detail: choice.hint,
      }));
      return (
        <SuggestInput
          id={id}
          value={typeof value === "string" ? value : ""}
          onValueChange={onChange}
          complete={(text) => completeWhole(text, choices)}
          openOnFocus
          invalid={invalid}
          placeholder={field.placeholder}
          className={cn("h-8 px-2.5", field.mono && "font-mono text-xs")}
        />
      );
    }
    default:
      return (
        <TextInput
          id={id}
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value)}
          inputMode={field.kind === "number" ? "decimal" : undefined}
          placeholder={field.kind === "text" ? field.placeholder : undefined}
          invalid={invalid}
          className={cn(
            field.mono && "font-mono text-xs",
            field.kind === "number" && "max-w-40 tabular-nums",
          )}
        />
      );
  }
}

function FormSkeleton() {
  return (
    <div className="flex flex-col gap-4">
      {Array.from({ length: 6 }, (_, index) => (
        <div
          key={index}
          className="grid gap-x-6 gap-y-1.5 sm:grid-cols-[8.5rem_minmax(0,1fr)]"
        >
          <Skeleton className="h-3 w-20 sm:mt-2.5" />
          <Skeleton className="h-8" />
        </div>
      ))}
    </div>
  );
}

type Phase =
  | { kind: "form" }
  | { kind: "applying" }
  | { kind: "tracking" }
  | { kind: "failed"; error: PlatformErrorDetail };

function useApplyShortcut(enabled: boolean, onApply: () => void) {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        onApply();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, onApply]);
}

function ResourceFieldRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return <FieldRow label={label}>{children}</FieldRow>;
}

function numberOf(value: FieldValue | undefined): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** The three resource fields of a site form as slider values; text stays the source. */
function resourceValuesOf(
  read: (path: string) => FieldValue | undefined,
): ResourceValues {
  return {
    memoryReservationMb: numberOf(read("memoryReservationMb")) ?? MIN_MEMORY_MB,
    memoryLimitMb: numberOf(read("memoryLimitMb")),
    cpuLimit: numberOf(read("cpuLimit")) ?? DEFAULT_CPU_LIMIT,
  };
}

function resourceTexts(next: ResourceValues): Record<string, FieldValue> {
  return {
    memoryReservationMb: String(next.memoryReservationMb),
    memoryLimitMb:
      next.memoryLimitMb === null ? "" : String(next.memoryLimitMb),
    cpuLimit: String(next.cpuLimit),
  };
}

function CreateResource({
  type,
  group,
}: {
  type: CreatableType;
  group: string;
}) {
  const url = useUrlState();
  const router = useRouter();
  const groups = useQuery(groupsQuery, ALL);
  const estate = useQuery(estateQuery, ALL);
  const contents = useQuery(groupContentsQuery, group || null);
  const tracked = useTrackedOperation();
  const [values, setValues] = useState<Record<string, FieldValue>>({});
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
  const siblings = contents.data?.resources ?? [];
  const all = estate.data ?? [];
  const context = { group, groupTags, siblings, estate: all };
  const fields = createFields(type, context, values);
  const valueOf = (field: CreateField): FieldValue =>
    values[field.path] ?? field.initial;

  const taken = new Set(
    siblings
      .filter((resource) => resource.type === type)
      .map((resource) => resource.name),
  );
  const suggested = groupData ? suggestName(type, group, groupTags, taken) : "";
  const name = nameDraft ?? suggested;
  const nameCheck = checkName(name, taken);
  const tagRows = rows ?? rowsOf(groupTags);
  const tags = tagsOf(tagRows);
  const properties = buildProperties(fields, values);
  const issues = createIssues(type, properties, tags);
  if (type === "Deniz.Web/sites") {
    for (const [path, field] of [
      ["repository.owner", "owner"],
      ["repository.name", "name"],
      ["repository.productionBranch", "branch"],
    ] as const) {
      const value =
        values[path] ?? fields.find((entry) => entry.path === path)?.initial;
      const issue = repositoryIssue(
        field,
        typeof value === "string" ? value : "",
      );
      if (issue) issues[path] ??= issue;
    }
  }

  const id =
    groupData && nameCheck.status === "ok"
      ? formatResourceId({ group, type, names: [name] })
      : null;
  const valid =
    id !== null && Object.keys(issues).length === 0 && !rowsInvalid(tagRows);
  const writer = useMemo(
    () => (id ? createWriter(type, id) : null),
    [type, id],
  );
  const change: ProposedChange | null = valid ? { properties, tags } : null;
  const plan = usePlan(phase.kind === "form" ? writer : null, change);
  const ready = phase.kind === "form" && canApply(plan) && change !== null;

  const vocabulary = tagVocabulary([
    ...all.map((resource) => resource.tags),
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

  // The request is frozen at Apply: once the resource exists, the live form
  // would read its own name as taken and suggest the next one.
  const apply = async (retry = false) => {
    const request =
      retry && submitted
        ? submitted
        : id && change
          ? { id, name, change, plan }
          : null;
    if (!request) return;
    setSubmitted(request);
    setPhase({ kind: "applying" });
    try {
      const active = retry
        ? retryWriter(type, request.id)
        : createWriter(type, request.id);
      landed(request.id, await active.apply(request.change, null));
    } catch (error) {
      setPhase({ kind: "failed", error: detailOf(error) });
    }
  };

  useApplyShortcut(ready, () => void apply());

  const groupChoices = groupOptions(groups.data ?? []);
  const body = { tags, properties };
  const path = id
    ? `${PLATFORM_API_PREFIX}${id}`
    : `${PLATFORM_API_PREFIX}/resourceGroups/${group || "{group}"}/providers/${type}/${name || "{name}"}`;
  const hcl = resourceHcl({ type, group: group || "", name, tags, properties });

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

  const busy = phase.kind !== "form";
  const loading =
    !groups.data || !estate.data || (group !== "" && !contents.data);

  return (
    <ConsolePage className="gap-8">
      <div className="grid gap-x-16 gap-y-10 xl:grid-cols-[minmax(0,40rem)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-9">
          <header className="flex flex-col gap-2">
            <div className="flex items-start gap-3">
              <KindIcon
                kind={kindOf(type)}
                className="mt-2.5 size-5 text-muted-foreground"
              />
              <h1 className="min-w-0 font-calistoga text-3xl leading-tight break-words text-accent-strong">
                {busy && submitted
                  ? submitted.name
                  : `New ${CREATE_LABEL[type]}`}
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
                    <Button
                      size="sm"
                      onClick={() => void apply(operation !== null)}
                    >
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
                    {submitted && operation ? (
                      <Button variant="ghost" size="sm" asChild>
                        <Link
                          href={resourceHref(submitted.id) ?? groupHref(group)}
                        >
                          Open
                        </Link>
                      </Button>
                    ) : null}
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
                      value={type}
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
                      options={groupChoices}
                      searchPlaceholder="Group"
                      placeholder="Choose a group"
                      icon={
                        groupData ? (
                          <HealthDot
                            health={
                              summarizeGroups([groupData], all)[0]?.health ??
                              "empty"
                            }
                          />
                        ) : undefined
                      }
                      invalid={
                        group !== "" && groups.data !== undefined && !groupData
                      }
                      onChange={(next) => {
                        setRows(null);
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

              <Section title="Properties">
                {loading ? (
                  <FormSkeleton />
                ) : (
                  <div className="flex flex-col gap-3.5">
                    {fields.map((field) => {
                      if (
                        field.path === "memoryLimitMb" ||
                        field.path === "cpuLimit"
                      ) {
                        return null;
                      }
                      if (field.path === "memoryReservationMb") {
                        const read = (path: string) => {
                          const match = fields.find(
                            (entry) => entry.path === path,
                          );
                          return match ? valueOf(match) : undefined;
                        };
                        return (
                          <ResourceSliders
                            key="resources"
                            value={resourceValuesOf(read)}
                            row={ResourceFieldRow}
                            issues={{
                              memoryReservationMb: issues.memoryReservationMb,
                              memoryLimitMb: issues.memoryLimitMb,
                              cpuLimit: issues.cpuLimit,
                            }}
                            onChange={(next) =>
                              setValues((current) => ({
                                ...current,
                                ...resourceTexts(next),
                              }))
                            }
                          />
                        );
                      }
                      // An untouched empty field is not an error yet; the
                      // plan line still counts it.
                      const issue =
                        values[field.path] !== undefined ||
                        valueOf(field) !== ""
                          ? (issues[field.path] ?? null)
                          : null;
                      return (
                        <FieldRow
                          key={field.path}
                          label={field.label}
                          htmlFor={`field-${field.path}`}
                          issue={issue}
                          note={
                            values[field.path] === undefined
                              ? field.note
                              : undefined
                          }
                        >
                          <FieldControl
                            field={field}
                            value={valueOf(field)}
                            invalid={issue !== null}
                            onChange={(next) =>
                              setValues((current) => ({
                                ...current,
                                [field.path]: next,
                              }))
                            }
                          />
                        </FieldRow>
                      );
                    })}
                  </div>
                )}
              </Section>

              <Section
                title="Tags"
                count={Object.keys(tags).length}
                actions={
                  <span className="flex items-center gap-2">
                    {rows === null &&
                    groupData &&
                    Object.keys(groupTags).length > 0 ? (
                      <span className="text-xs text-muted-foreground">
                        from {group}
                      </span>
                    ) : null}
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
                  </span>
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
                {issues.tags ? (
                  <p role="alert" className="text-xs text-status-critical">
                    {issues.tags}
                  </p>
                ) : null}
              </Section>

              <Section title="Plan">
                <PlanSummary
                  valid={valid}
                  issueCount={Object.keys(issues).length}
                  plan={<PlanView state={plan} />}
                  idle={plan.status === "idle"}
                />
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

        <aside aria-label="Request" className="hidden min-w-0 xl:block">
          <div className="sticky top-28">
            <RequestRail method="PUT" path={path} body={body} hcl={hcl} />
          </div>
        </aside>
      </div>
    </ConsolePage>
  );
}

function PlanSummary({
  valid,
  issueCount,
  plan,
  idle,
}: {
  valid: boolean;
  issueCount: number;
  plan: ReactNode;
  idle: boolean;
}) {
  if (!valid || idle) {
    return (
      <p className="text-xs text-muted-foreground">
        {issueCount > 0
          ? `${issueCount} ${issueCount === 1 ? "field" : "fields"} to fix`
          : "—"}
      </p>
    );
  }
  return <>{plan}</>;
}
