"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import {
  resourcePropertySchemas,
  type Tags,
  tagsSchema,
} from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { CopyButton } from "@repo/ui/copy-button";
import { JsonEditor, useJsonDraft } from "@repo/ui/json-editor";
import { Section } from "@repo/ui/section";
import { Pencil } from "lucide-react";
import { useMemo, useState } from "react";
import { z } from "zod";
import { stableJson } from "@/lib/console/diff";
import { usePlan, useResourceEdit } from "./edit-context";
import { canApply, PlanView } from "./plan-view";

function JsonEditing({ onClose }: { onClose: () => void }) {
  const { resource, writer, apply } = useResourceEdit();
  // Only what a write can change; the rest of the envelope is the registry's.
  const schema = useMemo(
    () =>
      z
        .object({
          tags: tagsSchema,
          properties: resourcePropertySchemas[resource.type],
        })
        .strict(),
    [resource.type],
  );
  const initial = { tags: resource.tags, properties: resource.properties };
  const draft = useJsonDraft(schema, initial);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const parsed = draft.result.ok ? draft.result.data : null;
  const parsedTags: Tags | null = parsed ? parsed.tags : null;
  const parsedProperties = parsed
    ? z.record(z.string(), z.unknown()).parse(parsed.properties)
    : null;
  const changed = parsed !== null && stableJson(parsed) !== stableJson(initial);
  const change =
    changed && parsedTags && parsedProperties
      ? { tags: parsedTags, properties: parsedProperties }
      : null;
  const plan = usePlan(writer, change);

  return (
    <div className="flex flex-col gap-4">
      <JsonEditor id="resource-json" draft={draft} rows={22} />
      {change ? <PlanView state={plan} /> : null}
      {failure ? (
        <p role="alert" className="text-xs text-status-critical">
          {failure}
        </p>
      ) : null}
      <div className="flex items-center gap-1">
        <Button
          size="sm"
          disabled={!change || !canApply(plan) || pending}
          onClick={async () => {
            if (!change) return;
            setPending(true);
            setFailure(null);
            try {
              await apply(change);
              onClose();
            } catch (error) {
              setFailure(errorMessage(error));
            } finally {
              setPending(false);
            }
          }}
        >
          Apply
        </Button>
        <Button variant="ghost" size="sm" disabled={pending} onClick={onClose}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function JsonTab() {
  const { resource, writer } = useResourceEdit();
  const [editing, setEditing] = useState(false);
  const json = JSON.stringify(resource, null, 2);
  return (
    <Section
      title={editing ? "JSON · tags and properties" : "JSON"}
      actions={
        editing ? undefined : (
          <>
            <CopyButton value={json} label="Copy JSON" />
            {writer ? (
              <Button
                variant="ghost"
                size="sm"
                className="text-muted-foreground"
                onClick={() => setEditing(true)}
              >
                <Pencil />
                Edit
              </Button>
            ) : null}
          </>
        )
      }
    >
      {editing ? (
        <JsonEditing onClose={() => setEditing(false)} />
      ) : (
        <pre className="max-h-[40rem] overflow-auto rounded-md bg-surface px-4 py-3 font-mono text-xs leading-relaxed text-accent-strong">
          {json}
        </pre>
      )}
    </Section>
  );
}
