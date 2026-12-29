import {
  AgentTerminal,
  relayTerminalSource,
  remotePollDelay,
} from "@repo/agent-terminal";
import { useMemo, useState } from "react";
import { sprintApi } from "./sprints";

export function SprintTerminal({
  runId,
  running,
  active,
}: {
  runId: string;
  running: boolean;
  active: boolean;
}) {
  const [live, setLive] = useState<boolean | null>(null);
  const source = useMemo(
    () =>
      relayTerminalSource({
        get: sprintApi.terminalGet,
        post: sprintApi.terminalPost,
        endpoint: `sprints/runs/${runId}/terminal`,
        onLive: setLive,
      }),
    [runId],
  );
  return (
    <AgentTerminal
      source={source}
      storageKey={`agents:sprint:${runId}`}
      running={running && live !== false}
      active={active}
      pollDelay={remotePollDelay}
      label="Sprint run terminal"
    />
  );
}
