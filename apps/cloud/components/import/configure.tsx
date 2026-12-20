"use client";

import { DEFAULT_CPU_LIMIT } from "@repo/schemas/cloud";
import {
  formatResourceId,
  groupNameSchema,
  type PlatformErrorDetail,
  parseSettingValue,
} from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { Kbd } from "@repo/ui/kbd";
import { SectionLabel } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { Switch } from "@repo/ui/switch";
import { cn } from "@repo/ui/utils";
import {
  Check,
  ChevronDown,
  ExternalLink,
  GitBranch,
  Loader2,
  RotateCcw,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { ErrorBlock } from "@/components/console/code-block";
import { ConsolePage } from "@/components/console/page";
import { ResourceSliders } from "@/components/console/resource-sliders";
import { SuggestInput } from "@/components/console/suggest-input";
import { useNow } from "@/components/console/use-now";
import { useUrlState } from "@/components/console/use-url-state";
import {
  CheckMark,
  ChoiceInput,
  FieldRow,
  INPUT,
  TextInput,
} from "@/components/create/controls";
import { FrameworkMark, frameworkLabel, ServiceMark } from "@/components/marks";
import { useReferenceCatalog } from "@/components/resource/use-catalog";
import { completeWhole } from "@/lib/console/complete";
import { checkName, groupProjectSlug } from "@/lib/console/create-model";
import {
  type EnvRow,
  envRowIssues,
  envValues,
  isBlankRow,
} from "@/lib/console/env-rows";
import { shortAge } from "@/lib/console/format";
import {
  createSiteBody,
  deriveGroupName,
  deriveSiteName,
  effectiveValue,
  groupTagsFromName,
  type ImportForm,
  OVERRIDE_FIELDS,
  type Override,
  type OverrideField,
  siteIssues,
  slugifyName,
} from "@/lib/console/import-model";
import { importedAs } from "@/lib/console/repo-picker";
import {
  formatCores,
  formatMb,
  type ResourceValues,
} from "@/lib/console/resource-scale";
import { deploymentHref, resourceHref } from "@/lib/console/routes";
import { resolveReferences } from "@/lib/console/settings-model";
import { ALL, groupContentsQuery, groupsQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import {
  detectKey,
  githubBranchesQuery,
  githubDetectQuery,
} from "@/lib/product-queries";
import type { DetectBuildResponse } from "@/lib/product-schemas";
import {
  DEPLOY_STEPS,
  type DeployProgress,
  type DeployStep,
  isOpen,
  runImportDeploy,
  type SiteRetry,
  STEP_LABEL,
  type StepStatus,
} from "./deploy-flow";
import { DirectoryPicker } from "./directory-picker";
import { blankEnvRow, EnvEditor } from "./env-editor";
import { PrivateBadge, useGithub } from "./github";
import { ImportCrumbs } from "./repo-picker";

const OVERRIDE_LABEL: Record<OverrideField, string> = {
  installCommand: "Install",
  buildCommand: "Build",
  startCommand: "Start",
  dockerfilePath: "Dockerfile",
};

const NO_OVERRIDES: Record<OverrideField, Override> = {
  installCommand: { enabled: false, value: "" },
  buildCommand: { enabled: false, value: "" },
  startCommand: { enabled: false, value: "" },
  dockerfilePath: { enabled: false, value: "" },
};

function detectedValue(
  detect: DetectBuildResponse | undefined,
  field: OverrideField,
): string | null {
  return detect?.resolved[field].value ?? null;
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

function FormSection({
  title,
  children,
  actions,
}: {
  title: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-4">
      <SectionLabel actions={actions}>{title}</SectionLabel>
      <div className="flex flex-col gap-4">{children}</div>
    </section>
  );
}

function OverrideRow({
  field,
  override,
  detected,
  prefill,
  loading,
  onChange,
}: {
  field: OverrideField;
  override: Override;
  detected: string | null;
  prefill: string | null;
  loading: boolean;
  onChange: (override: Override) => void;
}) {
  const id = `override-${field}`;
  return (
    <div className="grid items-center gap-x-6 gap-y-1.5 sm:grid-cols-[8.5rem_minmax(0,1fr)]">
      <label
        htmlFor={id}
        className="flex items-center justify-between gap-2 text-[13px] text-muted-foreground"
      >
        {OVERRIDE_LABEL[field]}
        <Switch
          size="sm"
          checked={override.enabled}
          aria-label={`Override ${OVERRIDE_LABEL[field].toLowerCase()}`}
          onCheckedChange={(enabled) =>
            onChange({
              enabled,
              value:
                enabled && override.value === ""
                  ? (prefill ?? "")
                  : override.value,
            })
          }
        />
      </label>
      {override.enabled ? (
        <TextInput
          id={id}
          value={override.value}
          placeholder={detected ?? ""}
          onChange={(event) =>
            onChange({ enabled: true, value: event.target.value })
          }
          className="font-mono text-xs"
        />
      ) : (
        <div
          id={id}
          className={cn(
            INPUT,
            "flex items-center border-dashed bg-transparent font-mono text-xs text-muted-foreground",
          )}
        >
          {loading ? (
            <Skeleton className="h-3 w-40" />
          ) : (
            <span className="truncate">{detected ?? "—"}</span>
          )}
        </div>
      )}
    </div>
  );
}

const STEP_TONE: Record<StepStatus, string> = {
  pending: "text-muted-foreground",
  running: "text-accent-strong",
  done: "text-status-good",
  skipped: "text-muted-foreground/60 line-through",
  failed: "text-status-critical",
};

function StepIcon({ status }: { status: StepStatus }) {
  if (status === "running") {
    return <Loader2 aria-hidden className="size-3.5 animate-spin" />;
  }
  if (status === "done") return <Check aria-hidden className="size-3.5" />;
  return (
    <span
      aria-hidden
      className={cn(
        "size-1.5 rounded-full bg-current",
        status === "pending" && "opacity-40",
      )}
    />
  );
}

function Progress({ progress }: { progress: DeployProgress }) {
  return (
    <ol className="flex flex-col gap-2" aria-live="polite">
      {DEPLOY_STEPS.map((step) => {
        const status = progress.steps[step];
        if (status === "skipped") return null;
        return (
          <li
            key={step}
            className={cn(
              "flex h-6 items-center gap-2.5 text-[13px] transition-colors duration-300",
              STEP_TONE[status],
            )}
          >
            <span className="flex size-4 items-center justify-center">
              <StepIcon status={status} />
            </span>
            {STEP_LABEL[step]}
            {step === "site" && progress.operation && status === "running" ? (
              <span className="text-xs text-muted-foreground">
                {progress.operation.status}
              </span>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

function PlanLine({
  label,
  children,
  source,
}: {
  label: string;
  children: ReactNode;
  source?: "preset" | "override";
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 py-2">
      <div className="flex items-center justify-between gap-2 text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
        {label}
        {source === "override" ? (
          <span className="tracking-normal normal-case text-status-info">
            override
          </span>
        ) : null}
      </div>
      <div className="min-w-0 font-mono text-xs break-all text-accent-strong">
        {children}
      </div>
    </div>
  );
}

/** `/new/site/{owner}/{repo}`: everything a first deploy needs, on one page. */
export function ConfigureImport({
  owner,
  repo,
}: {
  owner: string;
  repo: string;
}) {
  const router = useRouter();
  const url = useUrlState();
  const now = useNow(60_000);
  const { state: githubState } = useGithub();
  const groups = useQuery(groupsQuery, ALL);
  const branches = useQuery(githubBranchesQuery, `${owner}/${repo}`);

  const meta =
    githubState.kind === "ready"
      ? githubState.repositories.find(
          (entry) =>
            entry.owner.toLowerCase() === owner.toLowerCase() &&
            entry.name.toLowerCase() === repo.toLowerCase(),
        )
      : undefined;

  const [groupDraft, setGroupDraft] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [branchDraft, setBranchDraft] = useState<string | null>(null);
  const [rootDirectory, setRootDirectory] = useState("");
  const [frameworkChoice, setFrameworkChoice] = useState<string | null>(null);
  const [overrides, setOverrides] = useState(NO_OVERRIDES);
  const [envRows, setEnvRows] = useState<EnvRow[]>(() => [blankEnvRow()]);
  const [advanced, setAdvanced] = useState(false);
  const [projectDraft, setProjectDraft] = useState<string | null>(null);
  const [healthPath, setHealthPath] = useState("/");
  const [resources, setResources] = useState<ResourceValues>({
    memoryReservationMb: 256,
    memoryLimitMb: null,
    cpuLimit: DEFAULT_CPU_LIMIT,
  });
  const [progress, setProgress] = useState<DeployProgress | null>(null);
  const [deploying, setDeploying] = useState(false);
  const [submitted, setSubmitted] = useState<{
    group: string;
    siteId: string;
    name: string;
  } | null>(null);
  const [finished, setFinished] = useState<ReadonlySet<DeployStep>>(
    () => new Set(),
  );

  const siteCreated = finished.has("site");
  const group = groupDraft ?? (url.get("group") || deriveGroupName(repo));
  const groupValid = groupNameSchema.safeParse(group).success;
  const groupExists = (groups.data ?? []).some((entry) => entry.name === group);
  const contents = useQuery(groupContentsQuery, groupExists ? group : null);
  const siblings = groupExists ? (contents.data?.resources ?? []) : [];
  const taken = new Set(
    siblings
      .filter((resource) => resource.type === "Deniz.Web/sites")
      .map((resource) => resource.name),
  );
  const name = nameDraft ?? deriveSiteName(repo, rootDirectory, taken);
  const nameCheck = checkName(name, taken);

  const branchKnown =
    branchDraft !== null ||
    meta !== undefined ||
    branches.data !== undefined ||
    branches.error !== null ||
    (githubState.kind !== "loading" && githubState.kind !== "ready");
  const branch =
    branchDraft ?? meta?.defaultBranch ?? branches.data?.[0]?.name ?? "";

  const autoKey = branchKnown
    ? detectKey(owner, repo, branch, rootDirectory, null)
    : null;
  const chosenKey =
    branchKnown && frameworkChoice !== null
      ? detectKey(owner, repo, branch, rootDirectory, frameworkChoice)
      : autoKey;
  const auto = useQuery(githubDetectQuery, autoKey);
  const chosen = useQuery(githubDetectQuery, chosenKey);
  // Keeps the last answer on screen while a new directory or preset resolves.
  const [lastDetect, setLastDetect] = useState<DetectBuildResponse>();
  useEffect(() => {
    if (chosen.data) setLastDetect(chosen.data);
  }, [chosen.data]);
  const detect = chosen.data ?? lastDetect;
  const detecting =
    chosen.loading || (chosenKey !== null && !chosen.data && !chosen.error);
  const detectedFramework = auto.data?.resolved.framework ?? null;
  const framework = frameworkChoice ?? detectedFramework;

  const projectSlug =
    projectDraft ??
    groupProjectSlug(siblings) ??
    groupTagsFromName(group).product ??
    slugifyName(repo);

  const form: ImportForm = {
    owner,
    repo,
    branch,
    rootDirectory,
    framework: framework === "unknown" ? null : framework,
    projectSlug,
    overrides,
    healthPath,
    ...resources,
  };
  const issues = siteIssues(form);
  if (!branchKnown) delete issues["repository.productionBranch"];
  const envIssues = envRowIssues(envRows);
  const { targets } = useReferenceCatalog(group);
  const unresolved = new Set(
    envRows
      .filter(
        (row) =>
          !isBlankRow(row) &&
          resolveReferences(parseSettingValue(row.raw), group, targets).some(
            (reference) => reference.targetId === null,
          ),
      )
      .map((row) => row.key),
  );
  const envCount = envRows.filter((row) => !isBlankRow(row)).length;
  const blockers = [
    !groupValid ? "group" : null,
    nameCheck.status !== "ok" && !siteCreated ? "name" : null,
    !branchKnown ? "branch" : null,
    ...Object.keys(issues),
    Object.keys(envIssues).length > 0 ? "environment" : null,
    unresolved.size > 0 ? "references" : null,
  ].filter((entry): entry is string => entry !== null);
  const ready = blockers.length === 0 && !deploying;
  const siteId = formatResourceId({
    group,
    type: "Deniz.Web/sites",
    names: [name],
  });
  const created = siteCreated && submitted ? submitted : null;
  const siteRetry: SiteRetry | null = (() => {
    const last = progress?.steps.site === "failed" ? progress.operation : null;
    if (!last) return null;
    return isOpen(last)
      ? { kind: "resume", operationId: last.id }
      : { kind: "replace" };
  })();

  const deploy = async () => {
    if (!ready) return;
    setDeploying(true);
    const target = created ?? { group, siteId, name };
    setSubmitted(target);
    const done = new Set(finished);
    if (submitted?.group !== target.group) done.delete("group");
    const result = await runImportDeploy(
      {
        group: target.group,
        newGroupTags: groupExists ? null : groupTagsFromName(target.group),
        siteId: target.siteId,
        site: target.name,
        body: createSiteBody(form, envValues(envRows)),
        done,
        siteRetry,
      },
      (next) => {
        setProgress(next);
        setFinished(
          new Set(DEPLOY_STEPS.filter((step) => next.steps[step] === "done")),
        );
      },
    );
    if ("deploymentId" in result) {
      const href = deploymentHref(target.siteId, result.deploymentId);
      router.push(
        href ? `${href}?import=1` : (resourceHref(target.siteId) ?? "/"),
      );
      return;
    }
    setDeploying(false);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        void deploy();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const groupOptions = (groups.data ?? []).map((entry) => ({
    value: entry.name,
    detail: entry.tags.stage,
  }));
  const branchOptions = (branches.data ?? []).map((entry) => ({
    value: entry.name,
    label: entry.name,
    hint: entry.sha.slice(0, 7),
    icon: <GitBranch />,
  }));
  const presetOptions = (detect?.presets ?? auto.data?.presets ?? []).map(
    (preset) => ({
      value: preset.id,
      label: preset.label,
      icon: (
        <FrameworkMark
          framework={preset.id}
          size="sm"
          className="text-accent-strong"
        />
      ),
      hint: preset.id === detectedFramework ? "detected" : undefined,
    }),
  );
  const imported = meta ? importedAs(meta) : [];
  const locked = deploying || siteCreated;
  const error: PlatformErrorDetail | null = progress?.error ?? null;
  const resolved = detect?.resolved;
  const runtime = resolved?.runtime.value
    ? `${resolved.runtime.value}${resolved.runtimeVersion.value ? ` ${resolved.runtimeVersion.value}` : ""}`
    : null;

  return (
    <ConsolePage className="gap-8">
      <header className="flex flex-col gap-4">
        <ImportCrumbs
          trail={[
            { href: "/new", label: "New" },
            {
              href: url.get("group")
                ? `/new/site?group=${encodeURIComponent(url.get("group"))}`
                : "/new/site",
              label: "Import",
            },
          ]}
        />
        <div className="flex min-w-0 items-center gap-4">
          <span
            key={framework ?? "none"}
            className="animate-in fade-in-0 zoom-in-95 duration-300 motion-reduce:animate-none"
          >
            {auto.loading && !detect ? (
              <Skeleton className="size-14 rounded-xl" />
            ) : (
              <FrameworkMark
                framework={framework}
                tile
                size="xl"
                label={frameworkLabel(framework)}
              />
            )}
          </span>
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="min-w-0 truncate font-calistoga text-3xl leading-tight text-accent-strong">
              <span className="text-muted-foreground">{owner}/</span>
              {repo}
            </h1>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
              <a
                href={`https://github.com/${owner}/${repo}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 hover:text-accent-strong"
              >
                <ServiceMark service="github" size="xs" />
                github.com/{owner}/{repo}
                <ExternalLink aria-hidden className="size-3 opacity-60" />
              </a>
              {meta?.private ? <PrivateBadge /> : null}
              {meta?.pushedAt ? (
                <span className="tabular-nums">
                  pushed {shortAge(meta.pushedAt, now)} ago
                </span>
              ) : null}
              {detect?.workspace.isTurbo ? (
                <span className="inline-flex items-center gap-1">
                  <ServiceMark service="turborepo" size="xs" />
                  turborepo
                </span>
              ) : null}
              {imported.map((entry) => (
                <span
                  key={entry}
                  className="inline-flex items-center gap-1 font-mono text-[11px] text-status-good"
                >
                  <span
                    aria-hidden
                    className="size-1 rounded-full bg-current"
                  />
                  {entry}
                </span>
              ))}
            </div>
            {meta?.description ? (
              <p className="max-w-[70ch] text-[13px] text-foreground">
                {meta.description}
              </p>
            ) : null}
          </div>
        </div>
      </header>

      <div className="grid items-start gap-x-14 gap-y-10 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <fieldset
          disabled={locked}
          className="flex min-w-0 flex-col gap-10 disabled:opacity-70"
        >
          <FormSection title="Site">
            <FieldRow
              label="Group"
              htmlFor="import-group"
              issue={
                group !== "" && !groupValid
                  ? "Expected ^[a-z][a-z0-9-]{1,62}$"
                  : null
              }
              note={
                groups.data === undefined ? null : groupExists ? (
                  <CheckMark ok>{siblings.length} resources</CheckMark>
                ) : groupValid ? (
                  <span className="inline-flex flex-wrap items-center gap-2">
                    <span className="font-medium text-status-info">new</span>
                    {Object.entries(groupTagsFromName(group)).map(
                      ([key, value]) => (
                        <span key={key} className="font-mono">
                          {key}={value}
                        </span>
                      ),
                    )}
                  </span>
                ) : null
              }
            >
              <SuggestInput
                id="import-group"
                value={group}
                onValueChange={setGroupDraft}
                complete={(text) => completeWhole(text, groupOptions)}
                openOnFocus
                invalid={group !== "" && !groupValid}
                className="h-8 px-2.5 font-mono text-xs"
              />
            </FieldRow>
            <FieldRow
              label="Name"
              htmlFor="import-name"
              issue={
                nameCheck.status === "invalid"
                  ? nameCheck.message
                  : nameCheck.status === "taken"
                    ? `Taken in ${group}`
                    : nameCheck.status === "empty"
                      ? "Required"
                      : null
              }
              note={
                nameCheck.status === "ok" ? (
                  <CheckMark ok>
                    <span className="font-mono">
                      {group}/{name}
                    </span>
                  </CheckMark>
                ) : null
              }
            >
              <TextInput
                id="import-name"
                value={name}
                onChange={(event) => setNameDraft(event.target.value)}
                invalid={
                  nameCheck.status === "invalid" || nameCheck.status === "taken"
                }
                className="font-mono text-xs"
              />
            </FieldRow>
          </FormSection>

          <FormSection title="Source">
            <FieldRow
              label="Branch"
              htmlFor="import-branch"
              issue={issues["repository.productionBranch"]}
              note={
                branches.error ? (
                  <span className="text-status-warning">{branches.error}</span>
                ) : branch === meta?.defaultBranch ? (
                  "default"
                ) : null
              }
            >
              {branches.error ? (
                <TextInput
                  id="import-branch"
                  value={branch}
                  onChange={(event) => setBranchDraft(event.target.value)}
                  className="font-mono text-xs"
                />
              ) : (
                <ChoiceInput
                  id="import-branch"
                  value={branch}
                  options={branchOptions}
                  onChange={setBranchDraft}
                  icon={<GitBranch />}
                  searchPlaceholder="Branch"
                  className="font-mono text-xs"
                />
              )}
            </FieldRow>
            <FieldRow label="Root directory">
              <DirectoryPicker
                repo={{ owner, repo, branch }}
                value={rootDirectory}
                onChange={(path) => {
                  setRootDirectory(path);
                  setFrameworkChoice(null);
                }}
                detect={auto.data ?? detect}
              />
            </FieldRow>
          </FormSection>

          <FormSection
            title="Build"
            actions={
              detecting ? (
                <Loader2
                  aria-label="Detecting"
                  className="size-3.5 animate-spin text-muted-foreground"
                />
              ) : null
            }
          >
            <FieldRow
              label="Framework"
              htmlFor="import-framework"
              note={
                auto.error ? (
                  <span
                    title={auto.error}
                    className="line-clamp-1 text-status-warning"
                  >
                    Detection failed · {auto.error}
                  </span>
                ) : frameworkChoice !== null &&
                  frameworkChoice !== detectedFramework ? (
                  <button
                    type="button"
                    onClick={() => setFrameworkChoice(null)}
                    className="inline-flex items-center gap-1 hover:text-accent-strong"
                  >
                    <RotateCcw aria-hidden className="size-3" />
                    detected {frameworkLabel(detectedFramework)}
                  </button>
                ) : null
              }
            >
              <ChoiceInput
                id="import-framework"
                value={framework ?? ""}
                options={presetOptions}
                onChange={(value) =>
                  setFrameworkChoice(value === detectedFramework ? null : value)
                }
                placeholder={auto.loading ? "Detecting" : "Choose"}
                searchPlaceholder="Framework"
              />
            </FieldRow>
            {OVERRIDE_FIELDS.map((field) => (
              <OverrideRow
                key={field}
                field={field}
                override={overrides[field]}
                detected={detectedValue(detect, field)}
                prefill={detectedValue(chosen.data, field)}
                loading={detect === undefined && detecting}
                onChange={(next) =>
                  setOverrides((current) => ({ ...current, [field]: next }))
                }
              />
            ))}
          </FormSection>

          <FormSection title="Environment">
            <EnvEditor
              rows={envRows}
              onChange={setEnvRows}
              group={group}
              unresolved={unresolved}
            />
          </FormSection>

          <section className="flex flex-col gap-4">
            <SectionLabel
              actions={
                <Button
                  variant="ghost"
                  size="xs"
                  aria-expanded={advanced}
                  onClick={() => setAdvanced((open) => !open)}
                  className="text-muted-foreground"
                >
                  {advanced ? "Hide" : "Show"}
                  <ChevronDown
                    className={cn(
                      "transition-transform duration-200",
                      advanced && "rotate-180",
                    )}
                  />
                </Button>
              }
            >
              Advanced
            </SectionLabel>
            {advanced ? (
              <div className="flex flex-col gap-4 animate-in fade-in-0 slide-in-from-top-1 duration-200 motion-reduce:animate-none">
                <FieldRow
                  label="Project"
                  htmlFor="import-project"
                  issue={issues.projectSlug}
                >
                  <TextInput
                    id="import-project"
                    value={projectSlug}
                    onChange={(event) => setProjectDraft(event.target.value)}
                    className="font-mono text-xs"
                  />
                </FieldRow>
                <FieldRow
                  label="Health path"
                  htmlFor="import-health"
                  issue={issues.healthPath}
                >
                  <TextInput
                    id="import-health"
                    value={healthPath}
                    onChange={(event) => setHealthPath(event.target.value)}
                    placeholder={resolved?.healthPath.value ?? "/"}
                    className="font-mono text-xs"
                  />
                </FieldRow>
                <ResourceSliders
                  value={resources}
                  onChange={setResources}
                  row={ResourceFieldRow}
                  disabled={locked}
                  issues={{
                    memoryReservationMb: issues.memoryReservationMb,
                    memoryLimitMb: issues.memoryLimitMb,
                    cpuLimit: issues.cpuLimit,
                  }}
                />
              </div>
            ) : (
              <p className="font-mono text-xs text-muted-foreground">
                {projectSlug} · {formatMb(resources.memoryReservationMb)}
                {resources.memoryLimitMb === null
                  ? ""
                  : ` / ${formatMb(resources.memoryLimitMb)}`}{" "}
                · {formatCores(resources.cpuLimit)} · {healthPath}
              </p>
            )}
          </section>
        </fieldset>

        <aside className="flex flex-col gap-5 xl:sticky xl:top-8">
          <SectionLabel>Plan</SectionLabel>
          <div className="flex items-center gap-3">
            <FrameworkMark framework={framework} tile size="lg" />
            <div className="flex min-w-0 flex-col">
              <span className="truncate text-sm font-medium text-accent-strong">
                {frameworkLabel(framework)}
              </span>
              <span className="truncate font-mono text-xs text-muted-foreground">
                {[runtime, detect?.workspace.packageManager]
                  .filter(Boolean)
                  .join(" · ") || "—"}
              </span>
            </div>
          </div>
          <div className="flex flex-col divide-y divide-border/60 border-y border-border/60">
            <PlanLine label="Site">
              {group}/{name || "—"}
            </PlanLine>
            <PlanLine label="Source">
              {branch}
              {rootDirectory ? ` · ./${rootDirectory}` : ""}
            </PlanLine>
            {(["installCommand", "buildCommand", "startCommand"] as const).map(
              (field) => {
                const value = effectiveValue(
                  detectedValue(detect, field),
                  overrides[field],
                );
                return (
                  <PlanLine
                    key={field}
                    label={OVERRIDE_LABEL[field]}
                    source={value.source}
                  >
                    {value.value ?? (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </PlanLine>
                );
              },
            )}
            <PlanLine label="Environment">
              {envCount === 0 ? (
                <span className="text-muted-foreground">—</span>
              ) : (
                `${envCount} ${envCount === 1 ? "variable" : "variables"}`
              )}
            </PlanLine>
          </div>

          {progress ? <Progress progress={progress} /> : null}
          {error ? <ErrorBlock error={error} /> : null}

          <div className="flex flex-col gap-2">
            <Button
              className="h-9 w-full"
              disabled={!ready}
              onClick={() => void deploy()}
            >
              {deploying ? <Loader2 className="animate-spin" /> : null}
              {error ? "Retry" : "Deploy"}
              {!deploying ? (
                <Kbd className="ml-1 hidden bg-primary-foreground/15 text-primary-foreground sm:inline-flex">
                  ⌘↵
                </Kbd>
              ) : null}
            </Button>
            {blockers.length > 0 && !deploying ? (
              <p className="text-xs text-muted-foreground">
                <span className="text-status-critical">{blockers.length}</span>{" "}
                to fix: {blockers.join(", ")}
              </p>
            ) : null}
            {created && error ? (
              <Link
                href={resourceHref(created.siteId) ?? "/"}
                className="text-xs text-muted-foreground hover:text-accent-strong"
              >
                Open {created.name}
              </Link>
            ) : null}
          </div>
        </aside>
      </div>
    </ConsolePage>
  );
}
