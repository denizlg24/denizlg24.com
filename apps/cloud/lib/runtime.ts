import { buildUrl, type Query, sendRequest } from "@repo/cloud-ui/api-client";
import { toApiError, toTransportError } from "@repo/cloud-ui/api-error";
import {
  type ConsoleTicket,
  type ConsoleTicketRequest,
  consoleTicketSchema,
  PLATFORM_API_PREFIX,
  PLATFORM_CALLER_HEADER,
} from "@repo/schemas/platform";
import { createSseDecoder, type SseEvent } from "./console/sse";

const CALLER_HEADERS = { [PLATFORM_CALLER_HEADER]: "portal" };

/** Where a log viewer reads from: an SSE path and the event that carries a line. */
export interface LogSource {
  path: string;
  query?: Query;
  /** The build log sends unnamed events, runtime logs `log`. */
  lineEvent: "message" | "log";
}

export function buildLogSource(
  siteId: string,
  deploymentId: string,
): LogSource {
  return {
    path: `${PLATFORM_API_PREFIX}${siteId}/deployments/${deploymentId}/buildLogs`,
    lineEvent: "message",
  };
}

export function runtimeLogSource(
  siteId: string,
  options: { deploymentId?: string; tail: number },
): LogSource {
  return {
    path: `${PLATFORM_API_PREFIX}${siteId}/runtimeLogs`,
    query: { deploymentId: options.deploymentId, tail: options.tail },
    lineEvent: "log",
  };
}

export interface StreamHandlers {
  onLine: (line: string) => void;
  /** The server said the stream is over (`end`), as opposed to dropping it. */
  onEnd: () => void;
}

/**
 * Reads one SSE stream until it ends or `signal` aborts. A credentialed fetch
 * rather than EventSource: the session cookie lives on the API's origin and
 * EventSource reconnects on its own, which would replay a build log from the
 * first line into a view that already has it.
 */
export async function streamLog(
  source: LogSource,
  handlers: StreamHandlers,
  signal: AbortSignal,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(buildUrl(source.path, source.query), {
      credentials: "include",
      headers: { ...CALLER_HEADERS, Accept: "text/event-stream" },
      signal,
    });
  } catch (error) {
    if (signal.aborted) return;
    throw toTransportError(error);
  }
  if (!response.ok) throw await toApiError(response);
  if (!response.body) throw new Error("The log stream had no body");
  const reader = response.body.getReader();
  const text = new TextDecoder();
  const decoder = createSseDecoder((event: SseEvent) => {
    if (event.event === "end") handlers.onEnd();
    else if (event.event === source.lineEvent) handlers.onLine(event.data);
  });
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      decoder.push(text.decode(value, { stream: true }));
    }
    decoder.push(text.decode());
    decoder.flush();
  } catch (error) {
    if (signal.aborted) return;
    throw toTransportError(error);
  } finally {
    reader.releaseLock();
  }
}

/** A single-use, 30 s ticket for one console session; mint one per connect. */
export async function mintConsoleTicket(
  siteId: string,
  body: ConsoleTicketRequest,
): Promise<ConsoleTicket> {
  const response = await sendRequest(
    `${PLATFORM_API_PREFIX}${siteId}/console/tickets`,
    { method: "POST", body, headers: CALLER_HEADERS },
  );
  return consoleTicketSchema.parse(await response.json());
}
