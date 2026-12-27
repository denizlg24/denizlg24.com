"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import * as Y from "yjs";

import { call, getJson, messageOf } from "@/lib/api";
import type { SyncClient } from "@/lib/sync/client";
import type { BuildSummary, CompileEvent } from "./types";

export type BuildPhase =
  | { kind: "idle" }
  | { kind: "queued"; ahead: number }
  | { kind: "running" }
  /** Somebody else started it. */
  | { kind: "theirs"; by: string };

export interface BuildState {
  phase: BuildPhase;
  /** The last attempt, whose errors matter. */
  latest: BuildSummary | null;
  /** The last one that made pages, which stay up meanwhile. */
  good: BuildSummary | null;
  problem: string;
  loaded: boolean;
}

async function* readEvents(response: Response): AsyncGenerator<CompileEvent> {
  if (!response.body) return;
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const lines = (rest + value).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) if (line) yield JSON.parse(line);
  }
}

export function useBuild(client: SyncClient, project: string) {
  const [state, setState] = useState<BuildState>({
    phase: { kind: "idle" },
    latest: null,
    good: null,
    problem: "",
    loaded: false,
  });
  const running = useRef<{ again: boolean } | null>(null);
  const alive = useRef(true);
  /** Builds that finished here, so an answer asked for earlier can be told apart. */
  const finished = useRef(0);

  const load = useCallback(async () => {
    const asked = finished.current;
    try {
      const found = await getJson<Pick<BuildState, "latest" | "good">>(
        `/api/projects/${project}/builds`,
      );
      if (alive.current)
        setState((now) => ({
          ...now,
          ...(asked === finished.current
            ? found
            : { good: now.good ?? found.good }),
          loaded: true,
          phase: running.current ? now.phase : { kind: "idle" },
        }));
      return found;
    } catch {
      return null;
    }
  }, [project]);

  const typeset = useCallback(async (): Promise<void> => {
    if (running.current) {
      running.current.again = true;
      return;
    }
    const run = { again: false };
    running.current = run;
    const show = (change: Partial<BuildState>) => {
      if (alive.current) setState((now) => ({ ...now, ...change }));
    };
    show({ phase: { kind: "running" }, problem: "" });
    try {
      if (client.getSnapshot().role !== "viewer") await client.saved();
      const response = await call(`/api/projects/${project}/compile`, {
        method: "POST",
        body: new Uint8Array(Y.encodeStateVector(client.doc)),
        headers: { "content-type": "application/octet-stream" },
      });
      for await (const event of readEvents(response)) {
        if (event.type === "queued")
          show({ phase: { kind: "queued", ahead: event.ahead } });
        else if (event.type === "running") show({ phase: { kind: "running" } });
        else if (event.type === "failed") show({ problem: event.message });
        else if (event.type === "done") {
          finished.current += 1;
          show({
            latest: event.build,
            loaded: true,
            ...(event.build.ok && { good: event.build }),
          });
        }
      }
    } catch (error) {
      show({ problem: messageOf(error) });
    }
    running.current = null;
    show({ phase: { kind: "idle" } });
    if (run.again && alive.current) await typeset();
  }, [client, project]);

  useEffect(() => {
    alive.current = true;
    void load();
    let lapse: ReturnType<typeof setTimeout> | undefined;
    const stop = client.onNotice((notice) => {
      if (running.current) return;
      if (notice.type === "build") {
        clearTimeout(lapse);
        void load();
      }
      if (notice.type === "building") {
        setState((now) => ({
          ...now,
          phase: { kind: "theirs", by: notice.by },
        }));
        // Their build can die with their server and never report back.
        clearTimeout(lapse);
        lapse = setTimeout(() => void load(), 120_000);
      }
    });
    return () => {
      alive.current = false;
      clearTimeout(lapse);
      stop();
    };
  }, [client, load]);

  return { build: state, typeset };
}
