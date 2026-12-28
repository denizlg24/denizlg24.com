# Agent tasks

- **Task runs execute write tools unattended, by decision**, and a task may schedule
  others. `origin` and the UI's separation are the control, not a cap.
- A task takes `schedule` or `runAt`, never both. A spent one-off archives itself.
- Tasks with `workspaceSection` belong to a page block: hidden from the list and
  edited only through the block (`../workspace/AGENTS.md`).
- A run is a transcript in `AgentTaskRun.messages`, saved while it runs so the page
  can poll it. Lists carry summaries only. Older rows hold a flat `toolCalls`,
  which `serializeAgentTaskRun` rebuilds as tool parts.
- Runs share the agent-memory queue and its lease (`../agent-memory/AGENTS.md`).
