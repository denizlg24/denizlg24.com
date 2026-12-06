"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import { TAG_LIMIT, type Tags } from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { Section } from "@repo/ui/section";
import { cn } from "@repo/ui/utils";
import { Plus, Undo2, X } from "lucide-react";
import { useState } from "react";
import { SuggestInput } from "@/components/console/suggest-input";
import { completeWhole, tagVocabulary } from "@/lib/console/complete";
import { stableJson } from "@/lib/console/diff";
import { ALL, estateQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { usePlan, useResourceEdit } from "./edit-context";
import { canApply, PlanView } from "./plan-view";

interface TagRow {
  id: string;
  key: string;
  value: string;
  removed: boolean;
}

function rowsOf(tags: Tags): TagRow[] {
  return Object.entries(tags)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => ({ id: key, key, value, removed: false }));
}

function tagsOf(rows: readonly TagRow[]): Tags {
  const tags: Tags = {};
  for (const row of rows) if (!row.removed) tags[row.key] = row.value;
  return tags;
}

function keyIssue(rows: readonly TagRow[], row: TagRow): string | null {
  if (row.key === "") return "Required";
  if (row.key.length > 64) return "At most 64 characters";
  const duplicate = rows.some(
    (other) => other.id !== row.id && !other.removed && other.key === row.key,
  );
  return duplicate ? "Already set" : null;
}

const GRID =
  "grid min-h-8 grid-cols-[minmax(8rem,13rem)_minmax(0,1fr)_1.75rem] items-center gap-3";

let nextId = 0;

/**
 * The resource's tags, edited in place: click a key or value to change it,
 * Add opens an empty row at the top. Edits collect until Apply, previewed
 * with the what-if; keys and values complete from the rest of the estate.
 */
export function TagsEditor() {
  const { resource, writer, apply } = useResourceEdit();
  const estate = useQuery(estateQuery, ALL);
  const [rows, setRows] = useState<TagRow[] | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const saved = resource.tags;
  const current = rows ?? rowsOf(saved);
  const next = tagsOf(current);
  const dirty = rows !== null && stableJson(next) !== stableJson(saved);
  const invalid =
    current.some((row) => !row.removed && keyIssue(current, row) !== null) ||
    Object.keys(next).length > TAG_LIMIT;
  const plan = usePlan(writer, dirty && !invalid ? { tags: next } : null);

  const vocabulary = tagVocabulary(
    (estate.data ?? []).map((entry) => entry.tags),
  );
  const keyOptions = [...vocabulary.entries()]
    .sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]))
    .map(([key, values]) => ({ value: key, detail: `${values.size}` }));

  const update = (id: string, patch: Partial<TagRow>) =>
    setRows(current.map((row) => (row.id === id ? { ...row, ...patch } : row)));

  const add = () => {
    nextId += 1;
    const id = `new-${nextId}`;
    setRows([{ id, key: "", value: "", removed: false }, ...current]);
    setEditing(id);
  };

  const discard = () => {
    setRows(null);
    setEditing(null);
    setFailure(null);
  };

  const live = current.filter((row) => !row.removed).length;

  return (
    <Section
      title="Tags"
      count={live}
      actions={
        writer ? (
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            onClick={add}
          >
            <Plus />
            Add
          </Button>
        ) : undefined
      }
    >
      {current.length === 0 ? (
        <p className="text-xs text-muted-foreground">—</p>
      ) : (
        <ul className="flex flex-col">
          {current.map((row) => {
            const original = saved[row.id];
            const changed =
              original === undefined ||
              row.key !== row.id ||
              row.value !== original;
            const issue = row.removed ? null : keyIssue(current, row);
            const isEditing = editing === row.id && !row.removed && writer;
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
                          if (event.key === "Escape") setEditing(null);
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
                            setEditing(null);
                          }
                        }}
                      />
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={!writer || row.removed}
                        onClick={() => setEditing(row.id)}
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
                        disabled={!writer || row.removed}
                        onClick={() => setEditing(row.id)}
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
                  {writer ? (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={row.removed ? "Restore tag" : "Remove tag"}
                      className="text-muted-foreground md:opacity-0 md:group-hover/tag:opacity-100 md:focus-visible:opacity-100 md:data-[shown=true]:opacity-100"
                      data-shown={row.removed || isEditing ? "true" : "false"}
                      onClick={() => {
                        if (original === undefined && !row.removed) {
                          setRows(
                            current.filter((other) => other.id !== row.id),
                          );
                        } else {
                          update(row.id, { removed: !row.removed });
                        }
                        setEditing(null);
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
      )}
      {dirty ? (
        <div className="mt-2 flex flex-col gap-2 border-l-2 border-border pl-3">
          {invalid ? null : <PlanView state={plan} />}
          {failure ? (
            <p role="alert" className="text-xs text-status-critical">
              {failure}
            </p>
          ) : null}
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              disabled={invalid || !canApply(plan) || pending}
              onClick={async () => {
                setPending(true);
                setFailure(null);
                try {
                  await apply({ tags: next });
                  discard();
                } catch (error) {
                  setFailure(errorMessage(error));
                } finally {
                  setPending(false);
                }
              }}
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
