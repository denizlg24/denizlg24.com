"use client";

import { TAG_LIMIT, type Tags } from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { Undo2, X } from "lucide-react";
import { completeWhole } from "@/lib/console/complete";
import { SuggestInput } from "./suggest-input";

export interface TagRow {
  id: string;
  key: string;
  value: string;
  removed: boolean;
}

export function rowsOf(tags: Readonly<Tags>): TagRow[] {
  return Object.entries(tags)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => ({ id: key, key, value, removed: false }));
}

export function tagsOf(rows: readonly TagRow[]): Tags {
  const tags: Tags = {};
  for (const row of rows) if (!row.removed) tags[row.key] = row.value;
  return tags;
}

export function keyIssue(rows: readonly TagRow[], row: TagRow): string | null {
  if (row.key === "") return "Required";
  if (row.key.length > 64) return "At most 64 characters";
  if (row.value.length > 256) return "Value at most 256 characters";
  const duplicate = rows.some(
    (other) => other.id !== row.id && !other.removed && other.key === row.key,
  );
  return duplicate ? "Already set" : null;
}

export function rowsInvalid(rows: readonly TagRow[]): boolean {
  return (
    rows.some((row) => !row.removed && keyIssue(rows, row) !== null) ||
    Object.keys(tagsOf(rows)).length > TAG_LIMIT
  );
}

let nextId = 0;

export function newRow(): TagRow {
  nextId += 1;
  return { id: `new-${nextId}`, key: "", value: "", removed: false };
}

const GRID =
  "grid min-h-8 grid-cols-[minmax(6rem,13rem)_minmax(0,1fr)_1.75rem] items-center gap-3";

/**
 * Key/value rows edited in place against a baseline: a click turns a row into
 * inputs that complete keys and values from `vocabulary`, and a gutter mark
 * says how each row differs from `base` (+ added, ~ changed, − removed).
 */
export function TagRows({
  rows,
  base,
  onChange,
  editing,
  onEditingChange,
  vocabulary,
  editable = true,
  emptyLabel = "—",
}: {
  rows: readonly TagRow[];
  base: Readonly<Tags>;
  onChange: (rows: TagRow[]) => void;
  editing: string | null;
  onEditingChange: (id: string | null) => void;
  vocabulary: ReadonlyMap<string, ReadonlyMap<string, number>>;
  editable?: boolean;
  emptyLabel?: string;
}) {
  const keyOptions = [...vocabulary.entries()]
    .sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]))
    .map(([key, values]) => ({ value: key, detail: `${values.size}` }));

  const update = (id: string, patch: Partial<TagRow>) =>
    onChange(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));

  if (rows.length === 0) {
    return <p className="text-xs text-muted-foreground">{emptyLabel}</p>;
  }

  return (
    <ul className="flex flex-col">
      {rows.map((row) => {
        const original = base[row.id];
        const changed =
          original === undefined ||
          row.key !== row.id ||
          row.value !== original;
        const issue = row.removed ? null : keyIssue(rows, row);
        const isEditing = editing === row.id && !row.removed && editable;
        const values = [...(vocabulary.get(row.key)?.entries() ?? [])]
          .sort((a, b) => b[1] - a[1])
          .map(([value, count]) => ({ value, detail: `${count}` }));
        return (
          <li key={row.id} className="group/tag relative flex flex-col">
            <span
              aria-hidden
              className={cn(
                "absolute top-1.5 -left-4 w-2 font-mono text-xs",
                row.removed
                  ? "text-status-critical"
                  : original === undefined
                    ? "text-status-good"
                    : changed
                      ? "text-status-info"
                      : "text-transparent",
              )}
            >
              {row.removed ? "−" : original === undefined ? "+" : "~"}
            </span>
            <div className={GRID}>
              {isEditing ? (
                <>
                  <SuggestInput
                    aria-label="Tag key"
                    autoFocus={row.key === ""}
                    value={row.key}
                    onValueChange={(key) => update(row.id, { key })}
                    complete={(text) => completeWhole(text, keyOptions)}
                    invalid={issue !== null}
                    className="font-mono text-xs"
                    onKeyDown={(event) => {
                      if (event.key === "Escape") onEditingChange(null);
                    }}
                  />
                  <SuggestInput
                    aria-label="Tag value"
                    value={row.value}
                    onValueChange={(value) => update(row.id, { value })}
                    complete={(text) => completeWhole(text, values)}
                    className="font-mono text-xs"
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === "Escape") {
                        event.preventDefault();
                        onEditingChange(null);
                      }
                    }}
                  />
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={!editable || row.removed}
                    onClick={() => onEditingChange(row.id)}
                    className={cn(
                      "-mx-1.5 min-h-7 truncate rounded-md px-1.5 text-left font-mono text-xs text-muted-foreground enabled:hover:bg-surface",
                      row.removed && "line-through",
                      changed && !row.removed && "text-accent-strong",
                    )}
                  >
                    {row.key || "—"}
                  </button>
                  <button
                    type="button"
                    disabled={!editable || row.removed}
                    onClick={() => onEditingChange(row.id)}
                    className={cn(
                      "-mx-1.5 min-h-7 truncate rounded-md px-1.5 text-left font-mono text-xs text-accent-strong enabled:hover:bg-surface",
                      row.removed && "text-muted-foreground line-through",
                    )}
                  >
                    {row.value || (
                      <span className="text-muted-foreground">""</span>
                    )}
                  </button>
                </>
              )}
              {editable ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={row.removed ? "Restore tag" : "Remove tag"}
                  className="text-muted-foreground md:opacity-0 md:group-hover/tag:opacity-100 md:focus-visible:opacity-100 md:data-[shown=true]:opacity-100"
                  data-shown={row.removed || isEditing ? "true" : "false"}
                  onClick={() => {
                    if (original === undefined && !row.removed) {
                      onChange(rows.filter((other) => other.id !== row.id));
                    } else {
                      update(row.id, { removed: !row.removed });
                    }
                    onEditingChange(null);
                  }}
                >
                  {row.removed ? <Undo2 /> : <X />}
                </Button>
              ) : null}
            </div>
            {issue ? (
              <p role="alert" className="pb-1 text-xs text-status-critical">
                {issue}
              </p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
