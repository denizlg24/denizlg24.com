import {
  TERMINAL_SESSION_PREFIX,
  type TerminalSession,
} from "@repo/schemas/cloud";

/** The session with the latest activity; null for none. Ties keep the first. */
export function mostRecentSession(
  sessions: readonly TerminalSession[],
): TerminalSession | null {
  let best: TerminalSession | null = null;
  for (const session of sessions) {
    if (
      best === null ||
      Date.parse(session.lastActivityAt) > Date.parse(best.lastActivityAt)
    ) {
      best = session;
    }
  }
  return best;
}

const SESSION_UUID =
  /([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A short name for a session id: the first block of the UUID the API ends
 * every id with (`s_<namespace>_<uuid>`), else the id without the tmux
 * `cloud-` prefix.
 */
export function sessionLabel(id: string): string {
  const uuid = id.match(SESSION_UUID);
  if (uuid?.[1]) return uuid[1].toLowerCase();
  return id.startsWith(TERMINAL_SESSION_PREFIX)
    ? id.slice(TERMINAL_SESSION_PREFIX.length)
    : id;
}
