"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import {
  type ParsedResourceId,
  parseSettingValue,
  type SettingValue,
} from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { Input } from "@repo/ui/input";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { Check, Eye, EyeOff, Pencil, Plus, Undo2, X } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useMemo, useState } from "react";
import { FilterBar } from "@/components/console/filter-bar";
import { KindIcon } from "@/components/console/glyphs";
import { LABEL_CLASS, SortHeader } from "@/components/console/sort-header";
import { SuggestInput } from "@/components/console/suggest-input";
import { useUrlState } from "@/components/console/use-url-state";
import { completeReference } from "@/lib/console/reference-complete";
import { resourceHref } from "@/lib/console/routes";
import { matchesQuery } from "@/lib/console/search";
import {
  type ReferenceResolution,
  type ReferenceTargets,
  resolveReferences,
  rowsFromValues,
  type SettingChange,
  type SettingKind,
  type SettingRow,
  settingChanges,
  siteSettingsId,
  validateSettingName,
  validateSettingValue,
  valuesFromRows,
} from "@/lib/console/settings-model";
import {
  formatSort,
  parseSort,
  type SortState,
  sortRows,
  toggleSort,
} from "@/lib/console/sort";
import { resourceQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import {
  conflictPaths,
  isEtagMismatch,
  refreshAfterWrite,
  usePlan,
  useTrackedOperation,
} from "./edit-context";
import { ConflictLine, OperationLine } from "./header";
import { canApply, PlanView } from "./plan-view";
import { useReferenceCatalog } from "./use-catalog";
import { upsertWriter } from "./writers";

const KINDS: readonly SettingKind[] = [
  "plain",
  "vault",
  "resource",
  "template",
];
const SORT_KEYS = ["name", "kind"] as const;
type SortKey = (typeof SORT_KEYS)[number];
const DEFAULT_SORT: SortState<SortKey> = { key: "name", desc: false };
const MASK = "••••••••";

const GRID =
  "grid grid-cols-[0.75rem_minmax(0,1fr)_auto] items-start gap-x-3 md:grid-cols-[0.75rem_minmax(9rem,0.8fr)_minmax(0,2fr)_5rem_5.5rem]";

/** `${@resource(db).host}` inside a template, split out so tokens render as chips. */
const TEMPLATE_TOKEN =
  /\$\{@resource\(([a-z][a-z0-9-]{1,62})\)\.([a-zA-Z]+)\}/g;

export function RefChip({
  resolution,
  muted = false,
}: {
  resolution: ReferenceResolution;
  muted?: boolean;
}) {
  const ok = resolution.targetId !== null;
  const href = resolution.targetId ? resourceHref(resolution.targetId) : null;
  const kind = resolution.reference.kind === "vault" ? "vault" : "data";
  const body = (
    <>
      <KindIcon kind={kind} className="size-3 text-muted-foreground" />
      <span className="truncate">{resolution.label}</span>
      {ok ? (
        <Check
          aria-label="Resolves"
          className="size-3 shrink-0 text-status-good"
        />
      ) : (
        <X
          aria-label="Does not resolve"
          className="size-3 shrink-0 text-status-critical"
        />
      )}
    </>
  );
  const className = cn(
    "inline-flex h-6 max-w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 align-middle font-mono text-[11px]",
    ok
      ? "bg-surface text-accent-strong"
      : "bg-status-critical/10 text-status-critical",
    muted && "opacity-60",
  );
  return href ? (
    <Link
      href={href}
      onClick={(event) => event.stopPropagation()}
      className={cn(className, "transition-colors hover:bg-muted")}
    >
      {body}
    </Link>
  ) : (
    <span className={className}>{body}</span>
  );
}

function TemplateValue({
  template,
  group,
  targets,
}: {
  template: string;
  group: string;
  targets: ReferenceTargets;
}) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of template.matchAll(TEMPLATE_TOKEN)) {
    const index = match.index ?? 0;
    if (index > last) {
      parts.push(
        <span key={`t${last}`} className="font-mono text-xs">
          {template.slice(last, index)}
        </span>,
      );
    }
    const [resolution] = resolveReferences(
      parseSettingValue(`@resource(${match[1]}).${match[2]}`),
      group,
      targets,
    );
    if (resolution)
      parts.push(<RefChip key={`r${index}`} resolution={resolution} />);
    else
      parts.push(
        <span key={`r${index}`} className="font-mono text-xs">
          {match[0]}
        </span>,
      );
    last = index + match[0].length;
  }
  if (last < template.length) {
    parts.push(
      <span key={`t${last}`} className="font-mono text-xs">
        {template.slice(last)}
      </span>,
    );
  }
  return <span className="flex flex-wrap items-center gap-1">{parts}</span>;
}

function ValueDisplay({
  value,
  group,
  targets,
  revealed,
  muted,
}: {
  value: SettingValue;
  group: string;
  targets: ReferenceTargets;
  revealed: boolean;
  muted: boolean;
}) {
  if (value.kind === "plain") {
    if (!revealed) {
      return (
        <span className="font-mono text-xs tracking-wider text-muted-foreground">
          {value.value === "" ? '""' : MASK}
        </span>
      );
    }
    return (
      <span
        className={cn(
          "block font-mono text-xs break-all text-accent-strong",
          muted && "text-muted-foreground",
        )}
      >
        {value.value === "" ? '""' : value.value}
      </span>
    );
  }
  if (value.kind === "template") {
    return (
      <TemplateValue
        template={value.template}
        group={group}
        targets={targets}
      />
    );
  }
  const [resolution] = resolveReferences(value, group, targets);
  return resolution ? <RefChip resolution={resolution} muted={muted} /> : null;
}

function rowMark(row: SettingRow, saved: Record<string, SettingValue>) {
  if (row.removed) return { mark: "−", tone: "text-status-critical" };
  if (row.original === null) return { mark: "+", tone: "text-status-good" };
  const before = saved[row.original];
  const after = parseSettingValue(row.raw);
  const changed =
    row.name !== row.original ||
    JSON.stringify(before) !== JSON.stringify(after);
  return changed
    ? { mark: "~", tone: "text-status-info" }
    : { mark: "", tone: "" };
}

function isResolved(
  value: SettingValue,
  group: string,
  targets: ReferenceTargets,
): boolean {
  return resolveReferences(value, group, targets).every(
    (resolution) => resolution.targetId !== null,
  );
}

function changeLine(change: SettingChange, reveal: boolean): ReactNode {
  const show = (text: string | null) => {
    if (text === null) return null;
    const value = parseSettingValue(text);
    if (value.kind !== "plain") return text;
    if (!reveal) return MASK;
    return value.value === "" ? '""' : value.value;
  };
  const tone =
    change.kind === "add"
      ? "text-status-good"
      : change.kind === "remove"
        ? "text-status-critical"
        : "text-status-info";
  const mark =
    change.kind === "add" ? "+" : change.kind === "remove" ? "−" : "~";
  return (
    <li
      key={change.name}
      className="grid grid-cols-[0.75rem_minmax(0,1fr)] gap-x-2 font-mono text-xs leading-5"
    >
      <span aria-hidden className={tone}>
        {mark}
      </span>
      <span className="min-w-0 truncate">
        <span className="text-accent-strong">{change.name}</span>{" "}
        {change.kind === "change" ? (
          <span className="text-muted-foreground">
            {show(change.before)} → {show(change.after)}
          </span>
        ) : change.kind === "add" ? (
          <span className="text-muted-foreground">{show(change.after)}</span>
        ) : null}
      </span>
    </li>
  );
}

let nextRowId = 0;

export function SiteSettingsTab({ siteId }: { siteId: ParsedResourceId }) {
  const settingsId = siteSettingsId(siteId);
  const group = siteId.group;
  const settings = useQuery(resourceQuery, settingsId);
  const { targets, catalog } = useReferenceCatalog(group);
  const url = useUrlState();
  const tracked = useTrackedOperation();

  const existing =
    settings.data?.data.type === "Deniz.Web/sites/settings"
      ? settings.data.data
      : null;
  const saved: Record<string, SettingValue> = existing?.properties.values ?? {};
  const etag = settings.data?.etag ?? existing?.etag ?? null;
  const writer = useMemo(
    () => upsertWriter(settingsId, existing),
    [settingsId, existing],
  );

  const [rows, setRows] = useState<SettingRow[] | null>(null);
  const [editing, setEditing] = useState<{
    key: string;
    snapshot: SettingRow | null;
  } | null>(null);
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const [revealAll, setRevealAll] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [conflict, setConflict] = useState<string[] | null>(null);
  const [expanded, setExpanded] = useState(false);

  const savedRows = useMemo(() => rowsFromValues(saved), [saved]);
  const current = rows ?? savedRows;
  const changes = settingChanges(saved, current);
  const issues = new Map(
    current.flatMap((row) => {
      if (row.removed) return [];
      const name = validateSettingName(row.name, current, row.key);
      const value = validateSettingValue(row.raw);
      return name || value ? [[row.key, { name, value }] as const] : [];
    }),
  );
  const valid = issues.size === 0;
  const plan = usePlan(
    writer,
    changes.length > 0 && valid
      ? { properties: { values: valuesFromRows(current) } }
      : null,
  );

  const query = url.get("q");
  const kinds = url.getAll("kind");
  const resolution = url.getAll("resolution");
  const sort = parseSort(url.get("sort"), SORT_KEYS, DEFAULT_SORT);

  const kindOfRow = (row: SettingRow) => parseSettingValue(row.raw).kind;
  const pinned = (row: SettingRow) =>
    row.original === null || editing?.key === row.key;
  const filtered = current.filter((row) => {
    if (pinned(row)) return true;
    const value = parseSettingValue(row.raw);
    const resolved = isResolved(value, group, targets);
    return (
      (kinds.length === 0 || kinds.includes(value.kind)) &&
      (resolution.length === 0 ||
        resolution.includes(resolved ? "resolved" : "unresolved")) &&
      matchesQuery(query, [row.name, value.kind === "plain" ? null : row.raw])
    );
  });
  const sorted = [
    ...filtered.filter((row) => row.original === null),
    ...sortRows(
      filtered.filter((row) => row.original !== null),
      sort,
      (row, key) => (key === "name" ? row.name : kindOfRow(row)),
    ),
  ];

  const update = (key: string, patch: Partial<SettingRow>) =>
    setRows(
      current.map((row) => (row.key === key ? { ...row, ...patch } : row)),
    );

  const add = () => {
    nextRowId += 1;
    const key = `new-${nextRowId}`;
    setRows([
      { key, original: null, name: "", raw: "", removed: false },
      ...current,
    ]);
    setEditing({ key, snapshot: null });
  };

  const startEdit = (row: SettingRow) => {
    if (row.removed) return;
    setEditing({ key: row.key, snapshot: row });
  };

  const cancelEdit = () => {
    if (!editing) return;
    const { key, snapshot } = editing;
    if (snapshot === null) {
      setRows(current.filter((row) => row.key !== key));
    } else {
      update(key, snapshot);
    }
    setEditing(null);
  };

  const doneEdit = () => {
    if (!editing) return;
    if (issues.has(editing.key)) return;
    setEditing(null);
  };

  const discard = () => {
    setRows(null);
    setEditing(null);
    setFailure(null);
    setExpanded(false);
  };

  const applyChanges = async () => {
    setPending(true);
    setFailure(null);
    const change = { properties: { values: valuesFromRows(current) } };
    try {
      const result = await writer.apply(change, etag);
      if (result.kind === "accepted") tracked.track(result.operation);
      if (result.kind === "done" && result.resource) {
        resourceQuery.prime(settingsId, {
          data: result.resource,
          etag: result.etag,
        });
      }
      refreshAfterWrite(settingsId);
      discard();
    } catch (error) {
      if (isEtagMismatch(error)) {
        setConflict(await conflictPaths(settingsId, existing));
      } else {
        setFailure(errorMessage(error));
      }
    } finally {
      setPending(false);
    }
  };

  if (settings.loading) {
    return (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-9 w-80" />
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} className="h-8" />
        ))}
      </div>
    );
  }
  if (settings.error && settings.status !== 404) {
    return (
      <p role="alert" className="text-sm text-status-critical">
        {settings.error}
      </p>
    );
  }

  const onSort = (column: SortKey) =>
    url.set({ sort: formatSort(toggleSort(sort, column)) });
  const count = (kind: SettingKind) =>
    current.filter((row) => !row.removed && kindOfRow(row) === kind).length;
  const unresolvedCount = current.filter(
    (row) =>
      !row.removed && !isResolved(parseSettingValue(row.raw), group, targets),
  ).length;
  const added = changes.filter((change) => change.kind === "add").length;
  const changed = changes.filter((change) => change.kind === "change").length;
  const removed = changes.filter((change) => change.kind === "remove").length;

  return (
    <div className="flex flex-col gap-4">
      {conflict ? (
        <ConflictLine
          paths={conflict.length > 0 ? conflict : ["values"]}
          onReload={async () => {
            setConflict(null);
            await settings.reload();
          }}
        />
      ) : null}
      {tracked.operation ? (
        <OperationLine
          operation={tracked.operation}
          onDismiss={tracked.dismiss}
        />
      ) : null}
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search settings"
        shown={filtered.filter((row) => !row.removed).length}
        total={current.filter((row) => !row.removed).length}
        facets={[
          {
            key: "kind",
            label: "Kind",
            options: KINDS.map((kind) => ({
              value: kind,
              label: kind,
              hint: count(kind),
            })),
            selected: kinds,
            onChange: (value) => url.set({ kind: value }),
          },
          {
            key: "resolution",
            label: "Resolution",
            options: [
              {
                value: "resolved",
                label: "resolved",
                icon: <Check className="text-status-good" />,
              },
              {
                value: "unresolved",
                label: "unresolved",
                icon: <X className="text-status-critical" />,
                hint: unresolvedCount,
              },
            ],
            selected: resolution,
            onChange: (value) => url.set({ resolution: value }),
          },
        ]}
      >
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={revealAll ? "Mask plain values" : "Reveal plain values"}
          aria-pressed={revealAll}
          className="text-muted-foreground"
          onClick={() => setRevealAll(!revealAll)}
        >
          {revealAll ? <EyeOff /> : <Eye />}
        </Button>
        <Button variant="outline" size="sm" onClick={add}>
          <Plus />
          Add
        </Button>
      </FilterBar>

      <div className="flex flex-col">
        <div className={cn(GRID, "h-8 items-center border-b")}>
          <span />
          <SortHeader column="name" sort={sort} onSort={onSort}>
            Name
          </SortHeader>
          <span className={cn(LABEL_CLASS, "hidden md:block")}>Value</span>
          <SortHeader
            column="kind"
            sort={sort}
            onSort={onSort}
            className="hidden md:inline-flex"
          >
            Kind
          </SortHeader>
          <span />
        </div>
        {sorted.length === 0 ? (
          <p className="py-6 text-xs text-muted-foreground">
            {current.length === 0 ? "—" : "No matches"}
          </p>
        ) : (
          <ul className="flex flex-col">
            {sorted.map((row) => {
              const value = parseSettingValue(row.raw);
              const { mark, tone } = rowMark(row, saved);
              const isEditing = editing?.key === row.key;
              const issue = issues.get(row.key);
              const shown = revealAll || revealed.has(row.key);
              if (isEditing) {
                const preview = resolveReferences(value, group, targets);
                return (
                  <li
                    key={row.key}
                    className={cn(
                      GRID,
                      "border-b border-border/60 bg-surface/50 py-2",
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn("pt-1.5 font-mono text-xs", tone)}
                    >
                      {mark}
                    </span>
                    <div className="flex min-w-0 flex-col gap-1">
                      <Input
                        aria-label="Name"
                        autoFocus={row.original === null}
                        value={row.name}
                        spellCheck={false}
                        autoComplete="off"
                        aria-invalid={issue?.name ? true : undefined}
                        onChange={(event) =>
                          update(row.key, { name: event.target.value })
                        }
                        onKeyDown={(event) => {
                          if (event.key === "Enter") doneEdit();
                          if (event.key === "Escape") cancelEdit();
                        }}
                        placeholder="NAME"
                        className="h-7 w-full rounded-md border border-border bg-background px-2 font-mono text-xs text-accent-strong outline-none placeholder:text-muted-foreground focus:border-ring/50 aria-invalid:border-status-critical/70"
                      />
                      {issue?.name ? (
                        <p
                          role="alert"
                          className="text-xs text-status-critical"
                        >
                          {issue.name}
                        </p>
                      ) : null}
                    </div>
                    <div className="col-span-3 col-start-2 flex min-w-0 flex-col gap-1 md:col-span-1 md:col-start-auto">
                      <SuggestInput
                        aria-label={`Value of ${row.name || "new setting"}`}
                        autoFocus={row.original !== null}
                        value={row.raw}
                        onValueChange={(raw) => update(row.key, { raw })}
                        complete={(text, caret) =>
                          completeReference(text, caret, catalog)
                        }
                        invalid={Boolean(issue?.value)}
                        placeholder="value, @vault( or @resource("
                        className="font-mono text-xs"
                        onKeyDown={(event) => {
                          if (event.key === "Enter") doneEdit();
                          if (event.key === "Escape") cancelEdit();
                        }}
                      />
                      {issue?.value ? (
                        <p
                          role="alert"
                          className="text-xs text-status-critical"
                        >
                          {issue.value}
                        </p>
                      ) : preview.length > 0 ? (
                        <span className="flex flex-wrap gap-1">
                          {preview.map((resolution) => (
                            <RefChip
                              key={resolution.label}
                              resolution={resolution}
                            />
                          ))}
                        </span>
                      ) : null}
                    </div>
                    <span className="hidden pt-1.5 text-xs text-muted-foreground md:block">
                      {value.kind}
                    </span>
                    <span className="row-start-1 col-start-3 flex justify-end gap-0.5 md:col-start-auto md:row-auto">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Done"
                        disabled={Boolean(issue)}
                        onClick={doneEdit}
                      >
                        <Check />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Cancel edit"
                        className="text-muted-foreground"
                        onClick={cancelEdit}
                      >
                        <X />
                      </Button>
                    </span>
                  </li>
                );
              }
              return (
                <li
                  key={row.key}
                  className={cn(
                    GRID,
                    "group/row min-h-9 border-b border-border/60 py-1.5 transition-colors hover:bg-surface/50",
                  )}
                >
                  <span
                    aria-hidden
                    className={cn("pt-1 font-mono text-xs", tone)}
                  >
                    {mark}
                  </span>
                  <button
                    type="button"
                    disabled={row.removed}
                    onClick={() => startEdit(row)}
                    className={cn(
                      "min-h-6 min-w-0 truncate text-left font-mono text-xs text-accent-strong",
                      row.removed && "text-muted-foreground line-through",
                    )}
                  >
                    {row.name}
                  </button>
                  <div
                    className={cn(
                      "col-span-3 col-start-2 flex min-h-6 min-w-0 items-center md:col-span-1 md:col-start-auto",
                      row.removed && "line-through opacity-60",
                    )}
                  >
                    <ValueDisplay
                      value={value}
                      group={group}
                      targets={targets}
                      revealed={shown}
                      muted={row.removed}
                    />
                  </div>
                  <span className="hidden pt-1 text-xs text-muted-foreground md:block">
                    {value.kind}
                  </span>
                  <span className="row-start-1 col-start-3 flex justify-end gap-0.5 md:col-start-auto md:row-auto">
                    {value.kind === "plain" && !revealAll && !row.removed ? (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={
                          shown ? `Mask ${row.name}` : `Reveal ${row.name}`
                        }
                        className="text-muted-foreground md:opacity-0 md:group-hover/row:opacity-100 md:focus-visible:opacity-100 md:data-[on=true]:opacity-100"
                        data-on={shown ? "true" : "false"}
                        onClick={() => {
                          const next = new Set(revealed);
                          if (shown) next.delete(row.key);
                          else next.add(row.key);
                          setRevealed(next);
                        }}
                      >
                        {shown ? <EyeOff /> : <Eye />}
                      </Button>
                    ) : null}
                    {!row.removed ? (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Edit ${row.name}`}
                        className="text-muted-foreground md:opacity-0 md:group-hover/row:opacity-100 md:focus-visible:opacity-100"
                        onClick={() => startEdit(row)}
                      >
                        <Pencil />
                      </Button>
                    ) : null}
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={
                        row.removed
                          ? `Restore ${row.name}`
                          : `Remove ${row.name}`
                      }
                      className={cn(
                        "text-muted-foreground md:opacity-0 md:group-hover/row:opacity-100 md:focus-visible:opacity-100",
                        row.removed && "md:opacity-100",
                      )}
                      onClick={() =>
                        row.original === null
                          ? setRows(
                              current.filter((other) => other.key !== row.key),
                            )
                          : update(row.key, { removed: !row.removed })
                      }
                    >
                      {row.removed ? <Undo2 /> : <X />}
                    </Button>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {changes.length > 0 || (rows !== null && !valid) ? (
        <div className="sticky bottom-0 z-10 border-t bg-background/95 py-3 backdrop-blur">
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <button
                type="button"
                onClick={() => setExpanded(!expanded)}
                aria-expanded={expanded}
                className="flex items-center gap-3 font-mono text-xs tabular-nums"
              >
                <span className="text-status-good">+{added}</span>
                <span className="text-status-info">~{changed}</span>
                <span className="text-status-critical">−{removed}</span>
                <span className="font-sans text-muted-foreground underline-offset-2 hover:underline">
                  {expanded ? "Hide" : "Changes"}
                </span>
              </button>
              <div className="min-w-0 flex-1">
                {valid ? (
                  <PlanView state={plan} hideDiffs />
                ) : (
                  <p className="text-xs text-status-critical">
                    {issues.size} invalid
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
                  disabled={
                    !valid || !canApply(plan) || pending || editing !== null
                  }
                  onClick={() => void applyChanges()}
                >
                  Apply
                </Button>
              </div>
            </div>
            {expanded ? (
              <ul className="flex flex-col">
                {changes.map((change) =>
                  changeLine(
                    change,
                    revealAll ||
                      current.some(
                        (row) =>
                          (row.name === change.name ||
                            row.original === change.name) &&
                          revealed.has(row.key),
                      ),
                  ),
                )}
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
    </div>
  );
}
