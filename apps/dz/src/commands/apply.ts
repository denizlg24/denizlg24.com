import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  formatResourceId,
  groupNameSchema,
  parseResourceId,
  propertiesInputSchema,
  type ResourceGroup,
  resourceGroupSchema,
  tagsSchema,
  WHAT_IF_MAX_ITEMS,
  type WhatIfChange,
  type WhatIfResult,
  whatIfModeSchema,
  whatIfOperationSchema,
  whatIfResultSchema,
} from "@repo/schemas/platform";
import { z } from "zod";
import type { ApiClient } from "../client";
import type { Command, Ctx } from "../command";
import { ApiError, CliError, EXIT_CHANGES, UsageError } from "../errors";
import { resolveResourceId } from "../ids";
import { readDocument } from "../input";
import { interactive, readLine } from "../prompt";
import { type WaitOptions, waitOptions, writeResource } from "../writes";
import { relativeId, summaryLine, whatIfText } from "./what-if";

const applyItemSchema = z.object({
  id: z.string().min(1),
  operation: whatIfOperationSchema.default("put"),
  tags: tagsSchema.optional(),
  properties: propertiesInputSchema.optional(),
});

/**
 * `incremental` plans only what is listed; `complete` also deletes every live
 * resource of the group that is not. Ids may omit `/resourceGroups/<group>/providers/`.
 */
const applyDocSchema = z.object({
  group: groupNameSchema,
  tags: tagsSchema.optional(),
  mode: whatIfModeSchema.default("incremental"),
  resources: z.array(applyItemSchema).max(WHAT_IF_MAX_ITEMS).default([]),
});
type ApplyDoc = z.infer<typeof applyDocSchema>;

interface Item {
  id: string;
  operation: z.infer<typeof whatIfOperationSchema>;
  tags?: z.infer<typeof tagsSchema>;
  properties?: z.infer<typeof propertiesInputSchema>;
}

interface GroupPlan {
  doc: ApplyDoc;
  items: Item[];
  existing: ResourceGroup | null;
  tagsChange: boolean;
  result: WhatIfResult | null;
}

async function loadDocs(path: string): Promise<ApplyDoc[]> {
  let files: string[] = [path];
  if (path !== "-") {
    const entries = await readdir(path).catch(() => null);
    if (entries) {
      files = entries
        .filter((entry) => /\.(ya?ml|json)$/.test(entry))
        .sort()
        .map((entry) => join(path, entry));
      if (files.length === 0) throw new UsageError(`No manifests in ${path}`);
    }
  }
  const docs: ApplyDoc[] = [];
  for (const file of files) {
    const raw =
      file === "-" ? await readDocument("-") : await readDocument(file);
    const parsed = applyDocSchema.safeParse(raw);
    if (!parsed.success)
      throw new UsageError(`${file}: ${parsed.error.message}`);
    docs.push(parsed.data);
  }
  const seen = new Set<string>();
  for (const doc of docs) {
    if (seen.has(doc.group))
      throw new UsageError(`Group ${doc.group} appears in two manifests`);
    seen.add(doc.group);
  }
  return docs;
}

function resolveItems(doc: ApplyDoc): Item[] {
  return doc.resources.map((item) => {
    const parsed = resolveResourceId(item.id, doc.group);
    if (parsed.group !== doc.group) {
      throw new UsageError(`${item.id} is not in group ${doc.group}`);
    }
    return {
      id: formatResourceId(parsed),
      operation: item.operation,
      tags: item.tags,
      properties: item.properties,
    };
  });
}

function tagsDiffer(
  a: Record<string, string>,
  b: Record<string, string>,
): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].some((key) => a[key] !== b[key]);
}

async function planGroup(api: ApiClient, doc: ApplyDoc): Promise<GroupPlan> {
  const items = resolveItems(doc);
  let existing: ResourceGroup | null = null;
  try {
    existing = (
      await api.json(resourceGroupSchema, "GET", `/resourceGroups/${doc.group}`)
    ).data;
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) throw error;
  }
  const tagsChange =
    existing !== null &&
    doc.tags !== undefined &&
    tagsDiffer(existing.tags, doc.tags);
  const result = existing ? await whatIf(api, doc, items) : null;
  return { doc, items, existing, tagsChange, result };
}

async function whatIf(
  api: ApiClient,
  doc: ApplyDoc,
  items: Item[],
): Promise<WhatIfResult> {
  const { data } = await api.json(
    whatIfResultSchema,
    "POST",
    `/resourceGroups/${doc.group}/whatIf`,
    { body: { mode: doc.mode, resources: items } },
  );
  return data;
}

function planText(plans: GroupPlan[]): string {
  return plans
    .map((plan) => {
      const head = `group ${plan.doc.group}`;
      if (!plan.existing) {
        const lines = plan.items
          .filter((item) => item.operation !== "delete")
          .map((item) => `+ ${relativeId(item.id)}`);
        return [`+ ${head}`, ...lines].join("\n");
      }
      const lines = [plan.tagsChange ? `~ ${head} (tags)` : head];
      if (plan.result) lines.push(whatIfText(plan.result));
      return lines.join("\n");
    })
    .join("\n\n");
}

function blocked(result: WhatIfResult | null): WhatIfChange[] {
  return (result?.changes ?? []).filter(
    (change) => change.change !== "noChange" && change.blockedBy !== null,
  );
}

function countChanges(plans: GroupPlan[]): {
  changes: number;
  deletes: number;
} {
  let changes = 0;
  let deletes = 0;
  for (const plan of plans) {
    if (!plan.existing) changes += 1;
    if (plan.tagsChange) changes += 1;
    if (plan.result) {
      changes +=
        plan.result.summary.create +
        plan.result.summary.modify +
        plan.result.summary.delete;
      deletes += plan.result.summary.delete;
    } else {
      changes += plan.items.length;
    }
  }
  return { changes, deletes };
}

async function confirmApply(
  plans: GroupPlan[],
  changes: number,
): Promise<void> {
  if (!interactive()) {
    throw new UsageError("Applying needs --yes when not on a terminal");
  }
  for (const plan of plans) {
    if ((plan.result?.summary.delete ?? 0) === 0) continue;
    const typed = await readLine(
      `${plan.result?.summary.delete} delete(s) in ${plan.doc.group}. Type ${plan.doc.group} to confirm: `,
    );
    if (typed !== plan.doc.group) throw new CliError("ABORTED", "Aborted");
  }
  const answer = await readLine(`Apply ${changes} change(s)? [y/N] `);
  if (!/^y(es)?$/i.test(answer)) throw new CliError("ABORTED", "Aborted");
}

interface Applied {
  id: string;
  result: string;
}

async function applyGroup(
  api: ApiClient,
  plan: GroupPlan,
  wait: WaitOptions,
  applied: Applied[],
): Promise<void> {
  const { doc } = plan;
  const groupPath = `/resourceGroups/${doc.group}`;
  if (!plan.existing) {
    await api.request("PUT", groupPath, {
      body: doc.tags ? { tags: doc.tags } : {},
      ifNoneMatch: "*",
    });
    applied.push({ id: groupPath, result: "created" });
  } else if (plan.tagsChange) {
    await api.request("PUT", groupPath, {
      body: { tags: doc.tags },
      ifMatch: plan.existing.etag,
    });
    applied.push({ id: groupPath, result: "tags updated" });
  }

  const result =
    plan.existing && plan.result
      ? plan.result
      : await whatIf(api, doc, plan.items);
  const byId = new Map(plan.items.map((item) => [item.id, item]));
  const pending = result.changes.filter(
    (change) => change.change !== "noChange",
  );
  const ordered = [
    ...pending.filter((change) => change.change !== "delete"),
    ...pending.filter((change) => change.change === "delete").reverse(),
  ];

  for (const change of ordered) {
    const item = byId.get(change.resourceId);
    const path = change.resourceId;
    const name = parseResourceId(path)?.names.at(-1) ?? "";
    try {
      if (change.change === "delete") {
        await writeResource(
          api,
          "DELETE",
          path,
          {
            ifMatch: change.etag ?? undefined,
            query: change.confirmationRequired ? { confirm: name } : undefined,
          },
          wait,
        );
        applied.push({ id: path, result: "deleted" });
        continue;
      }
      const body = {
        ...(item?.tags ? { tags: item.tags } : {}),
        ...(item?.properties ? { properties: item.properties } : {}),
      };
      await writeResource(
        api,
        item?.operation === "patch" ? "PATCH" : "PUT",
        path,
        {
          body,
          ifMatch: change.etag ?? undefined,
          ifNoneMatch: change.etag === null ? "*" : undefined,
        },
        wait,
      );
      applied.push({
        id: path,
        result: change.change === "create" ? "created" : "updated",
      });
    } catch (error) {
      applied.push({ id: path, result: "failed" });
      throw error;
    }
  }
}

export const applyCommands: Command[] = [
  {
    path: ["apply"],
    summary: "Plan and apply a manifest of resources",
    usage: "-f <file|dir|-> [--what-if] [--yes]",
    options: {
      file: {
        type: "string",
        short: "f",
        description: "YAML/JSON manifest, a directory of them, or -",
      },
      "what-if": { type: "boolean", description: "print the plan and stop" },
      yes: { type: "boolean", short: "y", description: "apply without asking" },
      "detailed-exitcode": {
        type: "boolean",
        description: "exit 3 when the plan has changes (with --what-if)",
      },
      timeout: {
        type: "string",
        description: "seconds to wait per operation (default 600)",
      },
    },
    async run(ctx: Ctx) {
      const path = ctx.str("file");
      if (!path) throw new UsageError("-f <file|dir> is required");
      const docs = await loadDocs(path);
      const plans: GroupPlan[] = [];
      for (const doc of docs) plans.push(await planGroup(ctx.api, doc));

      const { changes, deletes } = countChanges(plans);
      const stuck = plans.flatMap((plan) => blocked(plan.result));
      const summary = plans
        .map((plan) =>
          plan.result ? summaryLine(plan.result.summary) : "new group",
        )
        .join("; ");
      ctx.print({
        data: plans.map((plan) => ({
          group: plan.doc.group,
          groupExists: plan.existing !== null,
          tagsChange: plan.tagsChange,
          whatIf: plan.result,
        })),
        text: `${planText(plans)}${plans.length > 1 ? `\n\n${summary}` : ""}`,
      });

      if (stuck.length > 0) {
        throw new CliError(
          "APPLY_BLOCKED",
          `${stuck.length} change(s) cannot be applied right now`,
        );
      }
      if (changes === 0) return undefined;
      if (ctx.bool("what-if")) {
        return ctx.bool("detailed-exitcode") ? EXIT_CHANGES : undefined;
      }
      if (!ctx.bool("yes")) await confirmApply(plans, changes);
      else if (deletes > 0)
        console.error(`applying ${deletes} delete(s) (--yes)`);

      const applied: Applied[] = [];
      const wait = { ...waitOptions(ctx), wait: true };
      try {
        for (const plan of plans)
          await applyGroup(ctx.api, plan, wait, applied);
      } catch (error) {
        for (const entry of applied)
          console.error(`${entry.result.padEnd(12)}${entry.id}`);
        throw error;
      }
      ctx.print({
        data: applied,
        table: {
          columns: ["RESULT", "ID"],
          rows: applied.map((entry) => [entry.result, entry.id]),
        },
      });
      return undefined;
    },
  },
];
