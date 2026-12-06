"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import { Button } from "@repo/ui/button";
import { Section } from "@repo/ui/section";
import { Plus } from "lucide-react";
import { useState } from "react";
import {
  newRow,
  rowsInvalid,
  rowsOf,
  type TagRow,
  TagRows,
  tagsOf,
} from "@/components/console/tag-rows";
import { tagVocabulary } from "@/lib/console/complete";
import { stableJson } from "@/lib/console/diff";
import { ALL, estateQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { usePlan, useResourceEdit } from "./edit-context";
import { canApply, PlanView } from "./plan-view";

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
  const invalid = rowsInvalid(current);
  const plan = usePlan(writer, dirty && !invalid ? { tags: next } : null);

  const vocabulary = tagVocabulary(
    (estate.data ?? []).map((entry) => entry.tags),
  );
  const add = () => {
    const row = newRow();
    setRows([row, ...current]);
    setEditing(row.id);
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
      <TagRows
        rows={current}
        base={saved}
        onChange={setRows}
        editing={editing}
        onEditingChange={setEditing}
        vocabulary={vocabulary}
        editable={writer !== null}
      />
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
