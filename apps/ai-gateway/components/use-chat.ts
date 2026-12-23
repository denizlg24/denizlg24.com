"use client";

import { useEffect, useRef, useState } from "react";
import { type ChatEvent, chatEvents, refusalOf } from "@/lib/chat-stream";
import type { PlaygroundInput } from "@/lib/playground";

export interface ChatState {
  status: "idle" | "running" | "done" | "stopped" | "failed";
  text: string;
  reasoning: string;
  tools: { name: string; arguments: string }[];
  traceId: string | null;
  error: string | null;
  finish: string | null;
  startedAt: number;
  firstAt: number | null;
  endedAt: number | null;
  /** Counted from the stream until the engine says the number. */
  output: number;
  input: number | null;
  cached: number | null;
  predictedMs: number | null;
}

const IDLE: ChatState = {
  status: "idle",
  text: "",
  reasoning: "",
  tools: [],
  traceId: null,
  error: null,
  finish: null,
  startedAt: 0,
  firstAt: null,
  endedAt: null,
  output: 0,
  input: null,
  cached: null,
  predictedMs: null,
};

function apply(state: ChatState, events: readonly ChatEvent[]): ChatState {
  const next = { ...state };
  for (const event of events) {
    switch (event.kind) {
      case "text":
        next.text += event.text;
        break;
      case "reasoning":
        next.reasoning += event.text;
        break;
      case "tool": {
        const call = next.tools[event.index] ?? { name: "", arguments: "" };
        next.tools = [...next.tools];
        next.tools[event.index] = {
          name: call.name + event.name,
          arguments: call.arguments + event.arguments,
        };
        break;
      }
      case "finish":
        next.finish = event.reason;
        break;
      case "usage":
        next.input = event.input;
        next.cached = event.cached;
        next.output = event.output ?? next.output;
        break;
      case "timings":
        next.predictedMs = event.predictedMs;
        break;
      case "error":
        next.error = event.message;
        break;
    }
    if (
      event.kind === "text" ||
      event.kind === "reasoning" ||
      event.kind === "tool"
    ) {
      next.firstAt ??= Date.now();
      next.output += 1;
    }
  }
  return next;
}

/** One streaming request at a time; a new one, or leaving the page, ends the last. */
export function useChat() {
  const [state, setState] = useState<ChatState>(IDLE);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  const start = async (input: PlaygroundInput) => {
    controller.current?.abort();
    const own = new AbortController();
    controller.current = own;
    setState({ ...IDLE, status: "running", startedAt: Date.now() });
    const update = (change: (state: ChatState) => ChatState) => {
      if (controller.current === own) setState(change);
    };
    try {
      const response = await fetch("/api/playground", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
        signal: own.signal,
      });
      const traceId = response.headers.get("x-trace-id");
      if (!response.ok || !response.body) {
        const error = await refusalOf(response);
        update((current) => ({
          ...current,
          status: "failed",
          traceId,
          error,
          endedAt: Date.now(),
        }));
        return;
      }
      update((current) => ({ ...current, traceId }));
      for await (const events of chatEvents(response.body))
        update((current) => apply(current, events));
      update((current) => ({
        ...current,
        status: current.error ? "failed" : "done",
        endedAt: Date.now(),
      }));
    } catch {
      update((current) => ({
        ...current,
        status: own.signal.aborted ? "stopped" : "failed",
        error: own.signal.aborted ? null : "The connection dropped",
        endedAt: Date.now(),
      }));
    }
  };

  return {
    state,
    start,
    stop: () => controller.current?.abort(),
    clear: () => {
      controller.current?.abort();
      setState(IDLE);
    },
  };
}
