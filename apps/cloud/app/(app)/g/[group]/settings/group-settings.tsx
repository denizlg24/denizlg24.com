"use client";

import { API_BASE_URL } from "@repo/cloud-ui/api-client";
import { errorMessage } from "@repo/cloud-ui/api-error";
import { pluralize } from "@repo/cloud-ui/format";
import {
  formatGroupId,
  LOCK_LEVELS,
  type Lock,
  PLATFORM_GROUP,
  type ResourceGroup,
} from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { CopyButton } from "@repo/ui/copy-button";
import { Section } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { Switch } from "@repo/ui/switch";
import { FilterTabs } from "@repo/ui/toolbar";
import {
  applyManifest,
  TFVARS_FILE,
  terraformFiles,
} from "dz/terraform/export";
import { Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import { CodeView } from "@/components/console/code-view";
import { LockLine } from "@/components/console/lock-line";
import { ConsolePage, LoadFailure } from "@/components/console/page";
import {
  newRow,
  rowsInvalid,
  rowsOf,
  type TagRow,
  TagRows,
  tagsOf,
} from "@/components/console/tag-rows";
import { TypedConfirm } from "@/components/console/typed-confirm";
import { useUrlState } from "@/components/console/use-url-state";
import { isEtagMismatch } from "@/components/resource/edit-context";
import { ConflictLine } from "@/components/resource/header";
import { DiffLine } from "@/components/resource/plan-view";
import { tagVocabulary } from "@/lib/console/complete";
import { diffValues, stableJson } from "@/lib/console/diff";
import { platform } from "@/lib/platform";
import {
  ALL,
  estateQuery,
  groupContentsQuery,
  groupExportResourcesQuery,
  groupLocksQuery,
  groupQuery,
  groupsQuery,
} from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";

function TagsSection({
  group,
  etag,
}: {
  group: ResourceGroup;
  etag: string | null;
}) {
  const groups = useQuery(groupsQuery, ALL);
  const estate = useQuery(estateQuery, ALL);
  const [rows, setRows] = useState<TagRow[] | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);

  const saved = group.tags;
  const current = rows ?? rowsOf(saved);
  const next = tagsOf(current);
  const dirty = rows !== null && stableJson(next) !== stableJson(saved);
  const invalid = rowsInvalid(current);
  const diffs = diffValues(saved, next, "tags");
  const vocabulary = tagVocabulary([
    ...(groups.data ?? []).map((entry) => entry.tags),
    ...(estate.data ?? []).map((entry) => entry.tags),
  ]);

  const discard = () => {
    setRows(null);
    setEditing(null);
    setFailure(null);
  };

  const apply = async () => {
    setPending(true);
    setFailure(null);
    try {
      const result = await platform.groups.patch(
        group.name,
        { tags: next },
        { ifMatch: etag ?? group.etag },
      );
      groupQuery.prime(group.name, result);
      groupsQuery.invalidate(ALL);
      discard();
    } catch (error) {
      if (isEtagMismatch(error)) setConflict(true);
      else setFailure(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <Section
      title="Tags"
      count={Object.keys(next).length}
      actions={
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground"
          onClick={() => {
            const row = newRow();
            setRows([row, ...current]);
            setEditing(row.id);
          }}
        >
          <Plus />
          Add
        </Button>
      }
    >
      {conflict ? (
        <ConflictLine
          paths={["tags"]}
          onReload={() => {
            setConflict(false);
            void groupQuery.load(group.name, true);
          }}
        />
      ) : null}
      <div className="pl-4">
        <TagRows
          rows={current}
          base={saved}
          onChange={setRows}
          editing={editing}
          onEditingChange={setEditing}
          vocabulary={vocabulary}
        />
      </div>
      {dirty ? (
        <div className="mt-1 flex flex-col gap-2 border-l-2 border-border pl-3">
          {invalid ? null : (
            <div className="flex flex-col gap-1">
              <ul className="flex flex-col">
                {diffs.map((diff) => (
                  <DiffLine key={diff.path} diff={diff} />
                ))}
              </ul>
              <p className="text-[11px] text-muted-foreground">
                modify · inline · local diff
              </p>
            </div>
          )}
          {failure ? (
            <p role="alert" className="text-xs text-status-critical">
              {failure}
            </p>
          ) : null}
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              disabled={invalid || pending}
              onClick={() => void apply()}
            >
              Apply
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={pending}
              onClick={discard}
            >
              Discard
            </Button>
          </div>
        </div>
      ) : null}
    </Section>
  );
}

function LocksSection({ group, locks }: { group: string; locks: Lock[] }) {
  const scope = formatGroupId(group);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const own = locks.filter((lock) => lock.scope === scope);
  const inside = locks.filter((lock) => lock.scope !== scope);

  const run = async (key: string, write: () => Promise<unknown>) => {
    setBusy(key);
    setFailure(null);
    try {
      await write();
      await groupLocksQuery.load(group, true);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Section title="Locks" count={locks.length}>
      <ul className="flex flex-col divide-y divide-border/60">
        {LOCK_LEVELS.map((level) => {
          const lock = own.find((entry) => entry.level === level);
          const id = `lock-${level}`;
          return (
            <li
              key={level}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 py-2.5"
            >
              <label
                htmlFor={id}
                className="text-[13px] font-medium text-accent-strong"
              >
                {level}
              </label>
              <Switch
                id={id}
                checked={lock !== undefined}
                disabled={busy !== null}
                onCheckedChange={(checked) =>
                  void run(level, () =>
                    checked
                      ? platform.locks.put(scope, level)
                      : platform.locks.delete(scope, level),
                  )
                }
              />
              {lock ? (
                <div className="col-span-2">
                  <LockLine lock={lock} showScope={false} showLevel={false} />
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {inside.length > 0 ? (
        <div className="flex flex-col gap-2 pt-2">
          <p className="text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
            On resources
          </p>
          {inside.map((lock) => (
            <LockLine
              key={lock.id}
              lock={lock}
              pending={busy !== null}
              onUnlock={() =>
                void run(lock.id, () =>
                  platform.locks.delete(lock.scope, lock.level),
                )
              }
            />
          ))}
        </div>
      ) : null}
      {failure ? (
        <p role="alert" className="text-xs text-status-critical">
          {failure}
        </p>
      ) : null}
    </Section>
  );
}

type ExportFormat = "tf" | "json";

const TF_FILES = [
  "main.tf",
  "imports.tf",
  "variables.tf",
  "backend.tf",
  "versions.tf",
] as const;
type TfFile = (typeof TF_FILES)[number];

function isTfFile(value: string): value is TfFile {
  return TF_FILES.some((file) => file === value);
}

function ExportSection({
  group,
  locks,
}: {
  group: ResourceGroup;
  locks: Lock[];
}) {
  const url = useUrlState();
  const resources = useQuery(groupExportResourcesQuery, group.name);
  const format: ExportFormat = url.get("export") === "json" ? "json" : "tf";
  const fileParam = url.get("file");
  const file: TfFile = isTfFile(fileParam) ? fileParam : "main.tf";
  // Plain setting values stay out of view, as with `--no-values`.
  const command = `dz group export -g ${group.name} --format ${format}${format === "tf" ? " --no-values" : ""}`;

  let body: ReactNode;
  if (!resources.data) {
    body = resources.error ? (
      <p role="alert" className="text-xs text-status-critical">
        {resources.error}
      </p>
    ) : (
      <Skeleton className="h-64" />
    );
  } else if (format === "json") {
    body = (
      <CodeView
        label={`${group.name}.json`}
        code={`${JSON.stringify(applyManifest(group, resources.data), null, 2)}\n`}
      />
    );
  } else {
    const files = terraformFiles({
      group,
      resources: resources.data,
      locks,
      apiUrl: API_BASE_URL,
    });
    body = (
      <div className="flex flex-col gap-2">
        <div className="overflow-x-auto">
          <FilterTabs
            value={file}
            onChange={(next) =>
              url.set({ file: next === "main.tf" ? null : next })
            }
            options={TF_FILES.filter(
              (name) => name === "main.tf" || files[name] !== "",
            ).map((name) => ({ value: name, label: name }))}
          />
        </div>
        <CodeView label={file} code={files[file] || "\n"} />
        <p className="text-xs text-muted-foreground">{TFVARS_FILE} withheld</p>
      </div>
    );
  }

  return (
    <Section
      title="Export"
      actions={
        <FilterTabs
          value={format}
          onChange={(next) =>
            url.set({ export: next === "tf" ? null : next, file: null })
          }
          options={[
            { value: "tf", label: "Terraform" },
            { value: "json", label: "JSON" },
          ]}
        />
      }
    >
      <div className="flex min-w-0 items-center gap-2 rounded-md bg-surface/70 py-1 pr-1 pl-3 dark:bg-surface">
        <span aria-hidden className="font-mono text-xs text-muted-foreground">
          $
        </span>
        <code className="min-w-0 flex-1 truncate font-mono text-xs text-accent-strong">
          {command}
        </code>
        <CopyButton
          value={command}
          label="Copy command"
          className="size-6 shrink-0 text-muted-foreground"
        />
      </div>
      {body}
    </Section>
  );
}

function DeleteSection({
  group,
  etag,
  locks,
  resourceCount,
}: {
  group: ResourceGroup;
  etag: string | null;
  locks: Lock[];
  resourceCount: number | null;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const scope = formatGroupId(group.name);
  const own = locks.filter((lock) => lock.scope === scope);
  const protectedGroup = group.name === PLATFORM_GROUP;
  const nonEmpty = resourceCount !== null && resourceCount > 0;
  const blocked = protectedGroup || own.length > 0 || nonEmpty;

  const unlock = async (lock: Lock) => {
    setUnlocking(true);
    try {
      await platform.locks.delete(lock.scope, lock.level);
      await groupLocksQuery.load(group.name, true);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setUnlocking(false);
    }
  };

  const remove = async () => {
    setPending(true);
    setFailure(null);
    try {
      await platform.groups.delete(group.name, {
        ifMatch: etag ?? group.etag,
      });
      groupsQuery.invalidate(ALL);
      router.push("/groups");
    } catch (error) {
      setFailure(errorMessage(error));
      setPending(false);
    }
  };

  const reasons = (
    <>
      {protectedGroup ? (
        <p className="text-xs text-muted-foreground">System group</p>
      ) : null}
      {nonEmpty ? (
        <p className="text-xs text-muted-foreground">
          Holds{" "}
          <span className="tabular-nums text-accent-strong">
            {pluralize(resourceCount ?? 0, "resource")}
          </span>
        </p>
      ) : null}
      {own.map((lock) => (
        <LockLine
          key={lock.id}
          lock={lock}
          showScope={false}
          pending={unlocking}
          onUnlock={() => void unlock(lock)}
        />
      ))}
    </>
  );

  return (
    <Section title="Delete">
      <div className="flex flex-col gap-2">
        {reasons}
        <div>
          <Button
            variant="outline"
            size="sm"
            disabled={blocked}
            className="text-destructive enabled:hover:text-destructive"
            onClick={() => setOpen(true)}
          >
            <Trash2 />
            Delete group
          </Button>
        </div>
      </div>
      <TypedConfirm
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setFailure(null);
        }}
        title={`Delete ${group.name}`}
        keyword={group.name}
        actionLabel="Delete group"
        blocked={blocked}
        pending={pending}
        error={failure}
        onConfirm={() => void remove()}
      >
        <p className="text-foreground">Deleted outright</p>
        {reasons}
      </TypedConfirm>
    </Section>
  );
}

function SettingsSkeleton() {
  return (
    <ConsolePage className="gap-10">
      {Array.from({ length: 3 }, (_, index) => (
        <div key={index} className="flex flex-col gap-3">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-8" />
          <Skeleton className="h-8 w-2/3" />
        </div>
      ))}
    </ConsolePage>
  );
}

export function GroupSettings({ group }: { group: string }) {
  const detail = useQuery(groupQuery, group);
  const locks = useQuery(groupLocksQuery, group);
  const contents = useQuery(groupContentsQuery, group);

  if (detail.status === 404) {
    return (
      <ConsolePage>
        <p className="font-mono text-xs text-muted-foreground">
          {formatGroupId(group)} · Not found
        </p>
      </ConsolePage>
    );
  }
  if (!detail.data || !locks.data) {
    const failed = detail.error ?? locks.error;
    if (failed) {
      return (
        <ConsolePage>
          <LoadFailure
            error={failed}
            unreachable={detail.unreachable || locks.unreachable}
            onRetry={() => {
              void detail.reload();
              void locks.reload();
            }}
          />
        </ConsolePage>
      );
    }
    return <SettingsSkeleton />;
  }

  const data = detail.data.data;
  return (
    <ConsolePage>
      <div className="flex w-full max-w-4xl flex-col gap-12">
        <TagsSection group={data} etag={detail.data.etag} />
        <LocksSection group={group} locks={locks.data} />
        <ExportSection group={data} locks={locks.data} />
        <DeleteSection
          group={data}
          etag={detail.data.etag}
          locks={locks.data}
          resourceCount={contents.data ? contents.data.resources.length : null}
        />
      </div>
    </ConsolePage>
  );
}
