"use client";

import {
  AgentTerminal,
  relayTerminalSource,
  remotePollDelay,
  terminalTheme,
} from "@repo/agent-terminal";
import type { CodingRunTerminalPage } from "@repo/schemas";
import { useMemo, useState } from "react";
import { useAdmin } from "../provider";
import "@repo/agent-terminal/styles.css";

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
    () =>
      relayTerminalSource({
        get: (path, { signal }) =>
          client.get<CodingRunTerminalPage>(path, { signal }),
        post: (path, body) => client.post(path, body),
        endpoint: `sprints/runs/${runId}/terminal`,
        onLive: setLive,
      }),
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
