# Agents

A local canvas for managing coding agents. Single owner; frequent desktop use alongside an editor.

## Platform
Tauri 2 desktop app (macOS first); Vite and React frontend, Rust PTY host. No server of its own or separate JS runtime at runtime; when signed in, sprint runs come from denizlg24.com.

## Workflow
Start with an empty, pannable and zoomable canvas. Right-click to choose Codex or Claude and a working directory. Launch the installed CLI in a native PTY. Move cards, expand a terminal, and interact exclusively through the CLI. Automatically discover child agents and draw parent connections; delegate through the per-session MCP bridge so children run in independent CLI terminals and close on completion; a finished child is announced to its idle parent rather than polled for. Stopped sessions resume in place. Review and commit each agent's changes from one Changes panel. Show activity and measured usage, preserving unknown values as unknown. Signed in to denizlg24.com, sprint runs appear as cards beside local agents, synced with web, and open as the same interactive terminal so a run can be steered, stopped or retried from the canvas.

## Constraints
Use the shared @repo/ui design system. Preserve CLI authentication and approval behavior. No agent API keys, direct model calls, or chat replacement. Model, reasoning, and permission choices are applied as CLI flags; bypass is explicit and optional. Local session records and bounded terminal output restore after app restarts; live processes stop when the app exits. Layout, open windows, window bounds, and terminal screen checkpoints persist locally. Thread messages use durable inboxes. Git status is read from the working directory. Sprint runs live on web: the app holds only a refresh token for the same native OAuth client the desktop app uses, and hiding a sprint card is local to this device.
