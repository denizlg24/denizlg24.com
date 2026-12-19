import {
  type SubscribeDrop,
  AgentTerminal as Terminal,
  type TerminalSource,
} from "@repo/agent-terminal";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useMemo } from "react";
import { api, native } from "./bridge";

const quotePath = (path: string) =>
  /^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`;

const subscribeDrop: SubscribeDrop = (host, send) => {
  const webview = (() => {
    try {
      return native ? getCurrentWebview() : null;
    } catch {
      return null;
    }
  })();
  if (!webview) return () => {};
  let cancelled = false;
  let unlisten: (() => void) | undefined;
  webview
    .onDragDropEvent((event) => {
      if (event.payload.type !== "drop") return;
      const scale = window.devicePixelRatio || 1;
      const x = event.payload.position.x / scale;
      const y = event.payload.position.y / scale;
      if (!host.contains(document.elementFromPoint(x, y))) return;
      send(`${event.payload.paths.map(quotePath).join(" ")} `);
    })
    .then((stop) => {
      if (cancelled) stop();
      else unlisten = stop;
    })
    .catch(() => {});
  return () => {
    cancelled = true;
    unlisten?.();
  };
};

export function AgentTerminal({
  id,
  running = true,
  active = false,
}: {
  id: string;
  running?: boolean;
  active?: boolean;
}) {
  const source = useMemo<TerminalSource>(
    () => ({
      read: (after) => api.read(id, after),
      write: (data) => api.write(id, data),
      resize: (cols, rows) => api.resize(id, cols, rows),
    }),
    [id],
  );
  return (
    <Terminal
      source={source}
      storageKey={`agents:terminal:${id}`}
      running={running}
      active={active}
      subscribeDrop={subscribeDrop}
    />
  );
}
