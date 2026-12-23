import type {
  Endpoint,
  TraceSource,
  TraceStatus,
} from "@repo/llm-core/contract";
import type { RunRow } from "./evals";

export const STATUS_LABEL: Record<TraceStatus, string> = {
  queued: "Queued",
  running: "Running",
  ok: "OK",
  error: "Error",
  cancelled: "Cancelled",
  rejected: "Rejected",
};
export const STATUS_FILL: Record<TraceStatus, string> = {
  queued: "bg-status-info/50",
  running: "bg-status-info",
  ok: "bg-status-good",
  error: "bg-status-critical",
  cancelled: "bg-muted-foreground/40",
  rejected: "bg-status-warning",
};
export const STATUS_TEXT: Record<TraceStatus, string> = {
  queued: "text-status-info",
  running: "text-status-info",
  ok: "text-muted-foreground",
  error: "text-status-critical",
  cancelled: "text-muted-foreground",
  rejected: "text-accent-strong",
};

export const ENDPOINT_LABEL: Record<Endpoint, string> = {
  "chat.completions": "Chat",
  completions: "Completions",
  responses: "Responses",
  messages: "Messages",
};
export const ENDPOINT_PATH: Record<Endpoint, string> = {
  "chat.completions": "/v1/chat/completions",
  completions: "/v1/completions",
  responses: "/v1/responses",
  messages: "/v1/messages",
};
export const SOURCE_LABEL: Record<TraceSource, string> = {
  api: "API",
  playground: "Playground",
  eval: "Eval",
};

export type RunStatus = RunRow["status"];
export const RUN_LABEL: Record<RunStatus, string> = {
  queued: "Queued",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};
export const RUN_FILL: Record<RunStatus, string> = {
  queued: "bg-status-info/50",
  running: "bg-status-info",
  completed: "bg-status-good",
  failed: "bg-status-critical",
  cancelled: "bg-muted-foreground/40",
};
export const isLive = (status: TraceStatus | RunStatus) =>
  status === "queued" || status === "running";
