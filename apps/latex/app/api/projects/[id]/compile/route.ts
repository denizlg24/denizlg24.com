import * as Y from "yjs";

import { compile } from "@/lib/compile/builds";
import type { CompileEvent } from "@/lib/compile/types";
import { HttpError, limit, projectRoute } from "@/lib/http/route";

export const dynamic = "force-dynamic";

/** The body is the editor's state vector: what must be in the build. */
export const POST = projectRoute("view", async (request, viewer, { id }) => {
  limit(`compile:${viewer.id}`, 30);
  const body = new Uint8Array(await request.arrayBuffer());
  const vector = body.length ? body : Y.encodeStateVector(new Y.Doc());
  try {
    Y.decodeStateVector(vector);
  } catch {
    throw new HttpError(400, "That is not a state vector");
  }
  const encoder = new TextEncoder();
  const gone = new AbortController();
  const signal = AbortSignal.any([request.signal, gone.signal]);
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: CompileEvent) => {
        if (!signal.aborted)
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      };
      await compile(id, viewer, vector, emit, signal);
      if (!signal.aborted) controller.close();
    },
    cancel: () => gone.abort(),
  });
  return new Response(stream, {
    headers: {
      "content-type": "application/x-ndjson",
      "cache-control": "no-store, no-transform",
    },
  });
});
