import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  activityEntrySchema,
  formatGroupId,
  LOCK_LEVELS,
  lockLevelSchema,
  lockSchema,
  type ResourceGroup,
  resourceGroupSchema,
  resourceSchema,
} from "@repo/schemas/platform";
import { z } from "zod";
import type { Command } from "../command";
import { UsageError } from "../errors";
import { parseTags } from "../input";
import { cell, listEnvelope } from "../output";
import { listAll } from "../paging";
import { confirmDestructive } from "../prompt";
import {
  applyManifest,
  TFVARS_FILE,
  terraformFiles,
} from "../terraform/export";
import { writeResource } from "../writes";
import { activityTable } from "./activity";

const lockListSchema = z.object({ value: z.array(lockSchema) });

function groupRow(group: ResourceGroup): string[] {
  return [
    group.name,
    group.provisioningState,
    Object.entries(group.tags)
      .map(([key, value]) => `${key}=${value}`)
      .join(","),
    group.systemData.lastModifiedAt,
  ];
}

const GROUP_COLUMNS = ["NAME", "STATE", "TAGS", "MODIFIED"];

export const groupCommands: Command[] = [
  {
    path: ["group", "list"],
    summary: "List resource groups",
    usage: "",
    async run(ctx) {
      const groups = await listAll(
        ctx.api,
        resourceGroupSchema,
        "/resourceGroups",
      );
      ctx.print({
        data: listEnvelope(groups),
        table: { columns: GROUP_COLUMNS, rows: groups.map(groupRow) },
      });
      return undefined;
    },
  },
  {
    path: ["group", "show"],
    summary: "Show a group and its locks",
    usage: "<name>",
    async run(ctx) {
      const name = ctx.positional(0, "name");
      const { data: group } = await ctx.api.json(
        resourceGroupSchema,
        "GET",
        `/resourceGroups/${name}`,
      );
      const { data: locks } = await ctx.api.json(
        lockListSchema,
        "GET",
        `/resourceGroups/${name}/locks`,
      );
      ctx.print({
        data: { ...group, locks: locks.value },
        table: {
          columns: [...GROUP_COLUMNS, "ETAG", "LOCKS"],
          rows: [
            [
              ...groupRow(group),
              group.etag,
              locks.value.map((lock) => lock.level).join(",") || "-",
            ],
          ],
        },
      });
      return undefined;
    },
  },
  {
    path: ["group", "create"],
    summary: "Create a resource group (fails if it exists)",
    usage: "<name>",
    options: {
      tag: { type: "string", multiple: true, description: "tag key=value" },
    },
    async run(ctx) {
      const name = ctx.positional(0, "name");
      const tags = parseTags(ctx.list("tag"));
      const { data: group } = await ctx.api.json(
        resourceGroupSchema,
        "PUT",
        `/resourceGroups/${name}`,
        { body: tags ? { tags } : {}, ifNoneMatch: "*" },
      );
      ctx.print({
        data: group,
        table: { columns: GROUP_COLUMNS, rows: [groupRow(group)] },
      });
      return undefined;
    },
  },
  {
    path: ["group", "delete"],
    summary: "Delete a resource group",
    usage: "<name> --confirm <name>",
    options: {
      confirm: {
        type: "string",
        description: "the group name, or type it when prompted",
      },
    },
    async run(ctx) {
      const name = ctx.positional(0, "name");
      await confirmDestructive(
        name,
        ctx.str("confirm"),
        `Delete group ${name}`,
      );
      await writeResource(
        ctx.api,
        "DELETE",
        `/resourceGroups/${name}`,
        {},
        { wait: false, timeoutSeconds: 0 },
      );
      ctx.print({
        data: { id: formatGroupId(name), deleted: true },
        table: {
          columns: ["RESULT", "ID"],
          rows: [["deleted", formatGroupId(name)]],
        },
      });
      return undefined;
    },
  },
  {
    path: ["group", "lock"],
    summary: "Put a lock on a group, or lift it with --remove",
    usage: "<name> [--level CanNotDelete|ReadOnly]",
    options: {
      level: {
        type: "string",
        description: `${LOCK_LEVELS.join("|")} (default CanNotDelete)`,
      },
      notes: { type: "string", description: "lock notes" },
      remove: { type: "boolean", description: "remove the lock" },
    },
    async run(ctx) {
      const name = ctx.positional(0, "name");
      const level = lockLevelSchema.safeParse(
        ctx.str("level") ?? "CanNotDelete",
      );
      if (!level.success) {
        throw new UsageError(`--level is one of ${LOCK_LEVELS.join("|")}`);
      }
      const path = `/resourceGroups/${name}/locks/${level.data}`;
      if (ctx.bool("remove")) {
        await ctx.api.request("DELETE", path);
        ctx.print({
          data: { group: name, level: level.data, locked: false },
          table: {
            columns: ["GROUP", "LOCK"],
            rows: [[name, `${level.data}: removed`]],
          },
        });
        return undefined;
      }
      const notes = ctx.str("notes");
      const { data: lock } = await ctx.api.json(lockSchema, "PUT", path, {
        body: notes === undefined ? {} : { notes },
      });
      ctx.print({
        data: lock,
        table: {
          columns: ["GROUP", "LEVEL", "NOTES"],
          rows: [[name, lock.level, cell(lock.notes)]],
        },
      });
      return undefined;
    },
  },
  {
    path: ["group", "export"],
    summary: "Export a group as an apply manifest or Terraform configuration",
    usage: "-g <group> [--format tf|json] [--out <dir>]",
    options: {
      format: { type: "string", description: "tf|json (default tf)" },
      out: {
        type: "string",
        description: "directory to write; stdout when omitted",
      },
      "no-values": {
        type: "boolean",
        description:
          "tf: leave settings.auto.tfvars (plain setting values) out",
      },
    },
    async run(ctx) {
      const name = ctx.groupName();
      const format = ctx.str("format") ?? "tf";
      if (format !== "tf" && format !== "json") {
        throw new UsageError("--format is one of tf|json");
      }
      const out = ctx.str("out");
      const { data: group } = await ctx.api.json(
        resourceGroupSchema,
        "GET",
        `/resourceGroups/${name}`,
      );
      const resources = await listAll(
        ctx.api,
        resourceSchema,
        `/resourceGroups/${name}/resources`,
        { children: "true" },
      );

      const files: Record<string, string> =
        format === "json"
          ? {
              [`${name}.json`]: `${JSON.stringify(applyManifest(group, resources), null, 2)}\n`,
            }
          : terraformFiles({
              group,
              resources,
              locks: (
                await ctx.api.json(
                  lockListSchema,
                  "GET",
                  `/resourceGroups/${name}/locks`,
                )
              ).data.value,
              apiUrl: ctx.settings.apiUrl,
            });

      if (ctx.bool("no-values")) delete files[TFVARS_FILE];

      if (out === undefined) {
        const names = Object.keys(files);
        for (const file of names) {
          if (format === "tf") console.log(`# ---- ${file} ----`);
          process.stdout.write(files[file] ?? "");
        }
        return undefined;
      }
      await mkdir(out, { recursive: true });
      for (const [file, content] of Object.entries(files)) {
        await Bun.write(join(out, file), content);
      }
      console.error(`wrote ${Object.keys(files).length} file(s) to ${out}`);
      return undefined;
    },
  },
  {
    path: ["group", "activity"],
    summary: "Show a group's activity log",
    usage: "<name>",
    options: {
      caller: {
        type: "string",
        description: "portal|cli|terraform|mcp|agent|system",
      },
      since: { type: "string", description: "ISO datetime" },
      limit: { type: "string", description: "max entries (default 50)" },
    },
    async run(ctx) {
      const name = ctx.positional(0, "name");
      const entries = await listAll(
        ctx.api,
        activityEntrySchema,
        `/resourceGroups/${name}/activity`,
        { caller: ctx.str("caller"), since: ctx.str("since") },
        ctx.int("limit") ?? 50,
      );
      ctx.print({ data: listEnvelope(entries), table: activityTable(entries) });
      return undefined;
    },
  },
];
