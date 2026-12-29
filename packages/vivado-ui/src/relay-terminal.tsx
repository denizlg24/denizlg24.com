"use client";

import {
  AgentTerminal,
  relayTerminalSource,
  remotePollDelay,
  terminalTheme,
} from "@repo/agent-terminal";
import type { CodingRunTerminalPage } from "@repo/schemas";
import { useMemo, useState } from "react";
import { useVivado } from "./host";
import { terminalsQuery } from "./query";
import "@repo/agent-terminal/styles.css";

export default function RelayTerminal({
  terminalId,
  label,
}: {
  terminalId: string;
  label: string;
}) {
  const { client } = useVivado();
  const [live, setLive] = useState(true);
  const source = useMemo(
    () =>
      relayTerminalSource({
        get: (path, { signal }) =>
          client.get<CodingRunTerminalPage>(path, { signal }),
        post: (path, body) => client.post(path, body),
        endpoint: `terminals/${terminalId}`,
        onLive: (next) => {
          setLive(next);
          if (!next) terminalsQuery.invalidate(client);
        },
      }),
    [client, terminalId],
  );
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      style={{ background: terminalTheme.background }}
    >
      <AgentTerminal
        source={source}
        storageKey={`vivado:terminal:${terminalId}`}
        running={live}
        pollDelay={remotePollDelay}
        label={label}
      />
    </div>
  );
}
