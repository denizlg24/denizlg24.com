import {
  type AcceptedWrite,
  acceptedWriteSchema,
  OPERATION_RETRY_AFTER_SECONDS,
  type Operation,
  operationSchema,
  type Resource,
  resourceSchema,
} from "@repo/schemas/platform";
import type { ApiClient, RequestOptions } from "./client";
import type { Ctx, OptionSpecs } from "./command";
import { CliError } from "./errors";
import type { Rendered } from "./output";

export const WAIT_OPTIONS: OptionSpecs = {
  "no-wait": {
    type: "boolean",
    description: "return the operation instead of waiting for it",
  },
  timeout: {
    type: "string",
    description: "seconds to wait for an operation (default 600)",
  },
};

const DEFAULT_TIMEOUT_SECONDS = 600;

export interface WaitOptions {
  wait: boolean;
  timeoutSeconds: number;
}

export function waitOptions(ctx: Ctx): WaitOptions {
  return {
    wait: !ctx.bool("no-wait"),
    timeoutSeconds: ctx.int("timeout") ?? DEFAULT_TIMEOUT_SECONDS,
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function isRunning(operation: Operation): boolean {
  return operation.status === "Accepted" || operation.status === "Running";
}

export function operationFailure(operation: Operation): CliError {
  return new CliError(
    operation.error?.code ?? `OPERATION_${operation.status.toUpperCase()}`,
    operation.error?.message ??
      `Operation ${operation.id} ${operation.status.toLowerCase()}`,
  );
}

/** Polls until the operation leaves Accepted/Running; a Failed or Canceled one throws. */
export async function waitForOperation(
  api: ApiClient,
  operationId: string,
  timeoutSeconds: number,
): Promise<Operation> {
  const deadline = Date.now() + timeoutSeconds * 1000;
  for (;;) {
    const { data, response } = await api.json(
      operationSchema,
      "GET",
      `/operations/${operationId}`,
    );
    if (!isRunning(data)) {
      if (data.status !== "Succeeded") throw operationFailure(data);
      return data;
    }
    if (Date.now() >= deadline) {
      throw new CliError(
        "OPERATION_TIMEOUT",
        `Operation ${operationId} still ${data.status} after ${timeoutSeconds}s`,
      );
    }
    const hinted = Number(response.headers.get("retry-after"));
    const seconds = hinted > 0 ? hinted : OPERATION_RETRY_AFTER_SECONDS;
    await sleep(Math.min(seconds, 10) * 1000);
  }
}

export type WriteOutcome =
  | { kind: "resource"; resource: Resource; created: boolean }
  | { kind: "operation"; operation: Operation; resource: Resource | null }
  | { kind: "deleted" };

/**
 * One mutating call. A 202 is followed to its operation (unless `wait` is off),
 * then the resource is read again so the caller sees the settled state.
 */
export async function writeResource(
  api: ApiClient,
  method: "PUT" | "PATCH" | "DELETE" | "POST",
  path: string,
  options: RequestOptions,
  wait: WaitOptions,
): Promise<WriteOutcome> {
  const response = await api.request(method, path, options);
  if (response.status === 204) return { kind: "deleted" };
  if (response.status === 202) {
    const accepted: AcceptedWrite = acceptedWriteSchema.parse(response.body);
    if (!wait.wait) {
      return {
        kind: "operation",
        operation: accepted.operation,
        resource: accepted.resource,
      };
    }
    const operation = await waitForOperation(
      api,
      accepted.operation.id,
      wait.timeoutSeconds,
    );
    if (method === "DELETE") return { kind: "deleted" };
    if (!accepted.resource)
      return { kind: "operation", operation, resource: null };
    const { data } = await api.json(resourceSchema, "GET", path);
    return { kind: "operation", operation, resource: data };
  }
  return {
    kind: "resource",
    resource: resourceSchema.parse(response.body),
    created: response.status === 201,
  };
}

export function renderWrite(outcome: WriteOutcome, id: string): Rendered {
  switch (outcome.kind) {
    case "deleted":
      return {
        data: { id, deleted: true },
        table: { columns: ["RESULT", "ID"], rows: [["deleted", id]] },
      };
    case "resource":
      return {
        data: outcome.resource,
        table: {
          columns: ["RESULT", "ID", "STATE", "ETAG"],
          rows: [
            [
              outcome.created ? "created" : "ok",
              outcome.resource.id,
              outcome.resource.provisioningState,
              outcome.resource.etag,
            ],
          ],
        },
      };
    case "operation":
      return {
        data: { operation: outcome.operation, resource: outcome.resource },
        table: {
          columns: ["RESULT", "ID", "STATE", "OPERATION"],
          rows: [
            [
              outcome.operation.status.toLowerCase(),
              outcome.resource?.id ?? id,
              outcome.resource?.provisioningState ?? "-",
              outcome.operation.id,
            ],
          ],
        },
      };
  }
}

export async function currentEtag(
  api: ApiClient,
  path: string,
): Promise<string> {
  const { data } = await api.json(resourceSchema, "GET", path);
  return data.etag;
}
