import {
  type Operation,
  operationParamsSchema,
  operationSchema,
} from "@repo/schemas/platform";
import type { Command, Ctx } from "../command";
import { UsageError } from "../errors";
import { cell } from "../output";
import { waitForOperation } from "../writes";

function operationId(ctx: Ctx): string {
  const parsed = operationParamsSchema.safeParse({
    operationId: ctx.positional(0, "operation"),
  });
  if (!parsed.success) throw new UsageError("Operation ids are UUIDs");
  return parsed.data.operationId;
}

function render(ctx: Ctx, operation: Operation): void {
  ctx.print({
    data: operation,
    table: {
      columns: [
        "ID",
        "STATUS",
        "ACTION",
        "TARGET",
        "CALLER",
        "STARTED",
        "ENDED",
        "ERROR",
      ],
      rows: [
        [
          operation.id,
          operation.status,
          operation.action,
          operation.target,
          operation.caller,
          operation.startedAt,
          cell(operation.endedAt),
          operation.error
            ? `${operation.error.code}: ${operation.error.message}`
            : "-",
        ],
      ],
    },
  });
}

export const opCommands: Command[] = [
  {
    path: ["op", "show"],
    summary: "Show an operation",
    usage: "<operation>",
    async run(ctx) {
      const { data } = await ctx.api.json(
        operationSchema,
        "GET",
        `/operations/${operationId(ctx)}`,
      );
      render(ctx, data);
      return undefined;
    },
  },
  {
    path: ["op", "wait"],
    summary: "Wait for an operation; exits 1 if it failed or was canceled",
    usage: "<operation> [--timeout seconds]",
    options: {
      timeout: { type: "string", description: "seconds to wait (default 600)" },
    },
    async run(ctx) {
      const id = operationId(ctx);
      const operation = await waitForOperation(
        ctx.api,
        id,
        ctx.int("timeout") ?? 600,
      );
      render(ctx, operation);
      return undefined;
    },
  },
];
