"use client";

import {
  AgentTerminal,
  type PollTick,
  type TerminalSource,
  terminalTheme,
} from "@repo/agent-terminal";
import type { CodingRunTerminalPage, TerminalInputEvent } from "@repo/schemas";
import { useMemo, useState } from "react";
import type { AdminClient } from "../client";
import { useAdmin } from "../provider";
import "@repo/agent-terminal/styles.css";

const INPUT_BATCH_MS = 15;
/** `terminalInputEventSchema` caps one input event. */
const INPUT_MAX_CHARS = 16_000;

function splitInput(data: string): string[] {
  const parts: string[] = [];
  let rest = data;
  while (rest.length > INPUT_MAX_CHARS) {
    let cut = INPUT_MAX_CHARS;
    const code = rest.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) parts.push(rest);
  return parts;
}

type Batch = {
  data: string;
  promise: Promise<void>;
  resolve: () => void;
  reject: (reason: unknown) => void;
};

function openBatch(): Batch {
  let resolve: () => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { data: "", promise, resolve, reject };
}

/**
 * Reads long-poll on the server. Input events go out one at a time in the
 * order they were made, and keystrokes landing within a few milliseconds of
 * each other share one request.
 */
function runTerminalSource(
  client: AdminClient,
  runId: string,
  onLive: (live: boolean) => void,
): TerminalSource {
  const endpoint = `sprints/runs/${runId}/terminal`;
  let chain: Promise<void> = Promise.resolve();
  let batch: Batch | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let size = "";

  const send = (event: TerminalInputEvent) => {
    const sent = chain.then(async () => {
      await client.post(`${endpoint}/input`, event);
    });
    chain = sent.catch(() => undefined);
    return sent;
  };

  const flush = () => {
    clearTimeout(timer);
    const current = batch;
    batch = null;
    if (!current) return;
    Promise.all(
      splitInput(current.data).map((data) => send({ kind: "input", data })),
    ).then(current.resolve, current.reject);
  };

  return {
    async read(after, signal) {
      const page = await client.get<CodingRunTerminalPage>(
        `${endpoint}?after=${after}&wait=1`,
        { signal },
      );
      onLive(page.live);
      return page;
    },
    write(data) {
      if (!batch) {
        batch = openBatch();
        timer = setTimeout(flush, INPUT_BATCH_MS);
      }
      batch.data += data;
      return batch.promise;
    },
    resize(cols, rows) {
      flush();
      if (`${cols}x${rows}` === size) return chain;
      size = `${cols}x${rows}`;
      return send({ kind: "resize", cols, rows });
    },
  };
}

/** The server holds each read open until output arrives. */
const remotePollDelay = ({ running, failed }: PollTick) =>
  failed ? 2_000 : running ? 0 : 60_000;

export function RunTerminal({
  runId,
  running,
}: {
  runId: string;
  running: boolean;
}) {
  const { client } = useAdmin();
  const [live, setLive] = useState<boolean | null>(null);
  const source = useMemo(
    () => runTerminalSource(client, runId, setLive),
    [client, runId],
  );
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      style={{ background: terminalTheme.background }}
    >
      <AgentTerminal
        source={source}
        storageKey={`sprints:terminal:${runId}`}
        running={running && live !== false}
        pollDelay={remotePollDelay}
        label="Run terminal"
      />
    </div>
  );
}
