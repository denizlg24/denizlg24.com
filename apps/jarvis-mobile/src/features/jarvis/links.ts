/**
 * The session a `jarvis://` link asks for, or null when it asks for none:
 * `listen` talks, `listen?alert=<id>` opens on that alert, `brief` has
 * Jarvis speak first.
 */
export function sessionForLink(link: string | null) {
  if (!link) return null;
  const match = /^jarvis:\/\/(listen|brief)(?:\?(.*))?$/.exec(link);
  if (!match) return null;
  if (match[1] === "brief") return { mode: "brief" } as const;
  const alertId = new URLSearchParams(match[2] ?? "").get("alert");
  return alertId
    ? ({ mode: "alert", alertId } as const)
    : ({ mode: "talk" } as const);
}
