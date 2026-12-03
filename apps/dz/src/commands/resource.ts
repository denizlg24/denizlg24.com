import {
  activityEntrySchema,
  formatResourceId,
  type ParsedResourceId,
  platformDateTimeSchema,
  REFERENCE_DIRECTIONS,
  type Resource,
  resourceGroupSchema,
  resourceReferenceSchema,
  resourceSchema,
  WHAT_IF_OPERATIONS,
  type WhatIfOperation,
  whatIfOperationSchema,
  whatIfResultSchema,
} from "@repo/schemas/platform";
import { z } from "zod";
import type { Command, Ctx, OptionSpecs } from "../command";
import { EXIT_CHANGES, UsageError } from "../errors";
import { lastName, resourceArg } from "../ids";
import { BODY_OPTIONS, resourceBody } from "../input";
import { cell, listEnvelope, shortType } from "../output";
import { listAll } from "../paging";
import { confirmDestructive } from "../prompt";
import {
  currentEtag,
  renderWrite,
  WAIT_OPTIONS,
  waitOptions,
  writeResource,
} from "../writes";
import { activityTable } from "./activity";
import { hasChanges, whatIfText } from "./what-if";

const IF_MATCH_OPTION: OptionSpecs = {
  "if-match": { type: "string", description: "etag the write must match" },
};

export function resourceRow(resource: Resource): string[] {
  return [
    resource.group,
    shortType(resource.type),
    resource.name,
    resource.provisioningState,
    resource.systemData.lastModifiedAt,
  ];
}

export const RESOURCE_COLUMNS = ["GROUP", "TYPE", "NAME", "STATE", "MODIFIED"];

export async function listResources(
  ctx: Ctx,
  group: string | undefined,
  query: Record<string, string | undefined>,
): Promise<Resource[]> {
  const groups = group
    ? [group]
    : (await listAll(ctx.api, resourceGroupSchema, "/resourceGroups")).map(
        (entry) => entry.name,
      );
  const found: Resource[] = [];
  for (const name of groups) {
    found.push(
      ...(await listAll(
        ctx.api,
        resourceSchema,
        `/resourceGroups/${name}/resources`,
        query,
      )),
    );
  }
  return found;
}

function pathOf(id: ParsedResourceId): string {
  return formatResourceId(id);
}

async function runWhatIf(
  ctx: Ctx,
  id: ParsedResourceId,
  operation: WhatIfOperation,
) {
  const body =
    operation === "delete"
      ? { resources: [{ id: pathOf(id), operation }] }
      : {
          resources: [
            { id: pathOf(id), operation, ...(await resourceBody(ctx)) },
          ],
        };
  const { data } = await ctx.api.json(
    whatIfResultSchema,
    "POST",
    `/resourceGroups/${id.group}/whatIf`,
    { body },
  );
  ctx.print({ data, text: whatIfText(data, true) });
  return ctx.bool("detailed-exitcode") && hasChanges(data)
    ? EXIT_CHANGES
    : undefined;
}

export const resourceCommands: Command[] = [
  {
    path: ["resource", "list"],
    summary: "List resources (all groups unless -g)",
    usage: "[-g group] [--type T] [--children] [--deleted]",
    options: {
      type: {
        type: "string",
        description: "e.g. Deniz.Data/postgresDatabases",
      },
      children: { type: "boolean", description: "include child resources" },
      deleted: { type: "boolean", description: "soft-deleted instead of live" },
    },
    async run(ctx) {
      const resources = await listResources(
        ctx,
        ctx.str("group") ?? ctx.settings.group ?? undefined,
        {
          type: ctx.str("type"),
          children: ctx.bool("children") ? "true" : undefined,
          deleted: ctx.bool("deleted") ? "true" : undefined,
        },
      );
      ctx.print({
        data: listEnvelope(resources),
        table: { columns: RESOURCE_COLUMNS, rows: resources.map(resourceRow) },
      });
      return undefined;
    },
  },
  {
    path: ["resource", "show"],
    summary: "Show one resource",
    usage: "<id>",
    async run(ctx) {
      const { data } = await ctx.api.json(
        resourceSchema,
        "GET",
        pathOf(resourceArg(ctx)),
      );
      ctx.print({ data });
      return undefined;
    },
  },
  {
    path: ["resource", "put"],
    summary: "Create or replace a resource (idempotent)",
    usage: "<id> [-f body.yaml] [--set k=v] [--tag k=v]",
    options: {
      ...BODY_OPTIONS,
      ...IF_MATCH_OPTION,
      create: { type: "boolean", description: "fail if it already exists" },
      ...WAIT_OPTIONS,
    },
    async run(ctx) {
      const id = pathOf(resourceArg(ctx));
      const outcome = await writeResource(
        ctx.api,
        "PUT",
        id,
        {
          body: await resourceBody(ctx),
          ifMatch: ctx.str("if-match"),
          ifNoneMatch: ctx.bool("create") ? "*" : undefined,
        },
        waitOptions(ctx),
      );
      ctx.print(renderWrite(outcome, id));
      return undefined;
    },
  },
  {
    path: ["resource", "patch"],
    summary: "Merge properties into a resource (etag read first)",
    usage: "<id> [-f body.yaml] [--set k=v] [--tag k=v]",
    options: { ...BODY_OPTIONS, ...IF_MATCH_OPTION, ...WAIT_OPTIONS },
    async run(ctx) {
      const id = pathOf(resourceArg(ctx));
      const body = await resourceBody(ctx);
      if (body.properties === undefined && body.tags === undefined) {
        throw new UsageError("Nothing to patch: pass -f, --set or --tag");
      }
      const outcome = await writeResource(
        ctx.api,
        "PATCH",
        id,
        {
          body,
          ifMatch: ctx.str("if-match") ?? (await currentEtag(ctx.api, id)),
        },
        waitOptions(ctx),
      );
      ctx.print(renderWrite(outcome, id));
      return undefined;
    },
  },
  {
    path: ["resource", "delete"],
    summary: "Delete a resource",
    usage: "<id> --confirm <name>",
    options: {
      confirm: {
        type: "string",
        description: "the resource name, or type it when prompted",
      },
      ...IF_MATCH_OPTION,
      ...WAIT_OPTIONS,
    },
    async run(ctx) {
      const parsed = resourceArg(ctx);
      const id = pathOf(parsed);
      const name = lastName(parsed);
      const confirm = await confirmDestructive(
        name,
        ctx.str("confirm"),
        `Delete ${id}`,
      );
      const outcome = await writeResource(
        ctx.api,
        "DELETE",
        id,
        { query: { confirm }, ifMatch: ctx.str("if-match") },
        waitOptions(ctx),
      );
      ctx.print(renderWrite(outcome, id));
      return undefined;
    },
  },
  {
    path: ["resource", "recover"],
    summary: "Recover a soft-deleted resource",
    usage: "<id>",
    options: { ...WAIT_OPTIONS },
    async run(ctx) {
      const id = pathOf(resourceArg(ctx));
      const outcome = await writeResource(
        ctx.api,
        "POST",
        `${id}/recover`,
        {},
        waitOptions(ctx),
      );
      ctx.print(renderWrite(outcome, id));
      return undefined;
    },
  },
  {
    path: ["resource", "purge"],
    summary: "Permanently purge a soft-deleted resource",
    usage: "<id> --confirm <name>",
    options: {
      confirm: {
        type: "string",
        description: "the resource name, or type it when prompted",
      },
      ...WAIT_OPTIONS,
    },
    async run(ctx) {
      const parsed = resourceArg(ctx);
      const id = pathOf(parsed);
      const confirm = await confirmDestructive(
        lastName(parsed),
        ctx.str("confirm"),
        `Purge ${id}`,
      );
      const outcome = await writeResource(
        ctx.api,
        "POST",
        `${id}/purge`,
        { query: { confirm } },
        waitOptions(ctx),
      );
      ctx.print(renderWrite(outcome, id));
      return undefined;
    },
  },
  {
    path: ["resource", "what-if"],
    summary: "Plan a put, patch or delete without applying it",
    usage: "<id> [-f body.yaml] [--op put|patch|delete]",
    options: {
      ...BODY_OPTIONS,
      op: {
        type: "string",
        description: `${WHAT_IF_OPERATIONS.join("|")} (default put)`,
      },
      "detailed-exitcode": {
        type: "boolean",
        description: "exit 3 when the plan has changes",
      },
    },
    async run(ctx) {
      const operation = whatIfOperationSchema.safeParse(ctx.str("op") ?? "put");
      if (!operation.success) {
        throw new UsageError(`--op is one of ${WHAT_IF_OPERATIONS.join("|")}`);
      }
      return runWhatIf(ctx, resourceArg(ctx), operation.data);
    },
  },
  {
    path: ["resource", "activity"],
    summary: "Show a resource's activity log",
    usage: "<id>",
    options: {
      caller: {
        type: "string",
        description: "portal|cli|terraform|mcp|agent|system",
      },
      since: { type: "string", description: "ISO datetime" },
      limit: { type: "string", description: "max entries (default 50)" },
    },
    async run(ctx) {
      const since = ctx.str("since");
      if (
        since !== undefined &&
        !platformDateTimeSchema.safeParse(since).success
      ) {
        throw new UsageError("--since expects an ISO datetime with offset");
      }
      const entries = await listAll(
        ctx.api,
        activityEntrySchema,
        `${pathOf(resourceArg(ctx))}/activity`,
        { caller: ctx.str("caller"), since },
        ctx.int("limit") ?? 50,
      );
      ctx.print({ data: listEnvelope(entries), table: activityTable(entries) });
      return undefined;
    },
  },
  {
    path: ["resource", "references"],
    summary: "Show what uses a resource, or what it uses",
    usage: "<id> [--direction inbound|outbound|both]",
    options: {
      direction: {
        type: "string",
        description: `${REFERENCE_DIRECTIONS.join("|")} (default inbound)`,
      },
    },
    async run(ctx) {
      const direction = ctx.str("direction");
      if (
        direction !== undefined &&
        !(REFERENCE_DIRECTIONS as readonly string[]).includes(direction)
      ) {
        throw new UsageError(
          `--direction is one of ${REFERENCE_DIRECTIONS.join("|")}`,
        );
      }
      const { data } = await ctx.api.json(
        z.object({ value: z.array(resourceReferenceSchema) }),
        "GET",
        `${pathOf(resourceArg(ctx))}/references`,
        { query: { direction } },
      );
      ctx.print({
        data: listEnvelope(data.value),
        table: {
          columns: ["FROM", "TO", "KIND", "PREFIX", "SCOPE", "CROSS-GROUP"],
          rows: data.value.map((edge) => [
            edge.from,
            edge.to,
            edge.kind,
            cell(edge.envPrefix),
            cell(edge.scope),
            edge.crossGroup ? "yes" : "no",
          ]),
        },
      });
      return undefined;
    },
  },
];
