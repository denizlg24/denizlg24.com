import { isResourceType, type ResourceType } from "@repo/schemas/platform";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Compact relative time for dense rows: `now`, `5m`, `3h`, `4d`, `6w`, then
 * an absolute `Mar 3`. A future time reads `in 2d`.
 */
export function shortAge(iso: string, now: number): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "—";
  const delta = now - at;
  const abs = Math.abs(delta);
  let text: string;
  if (abs < 45_000) return "now";
  if (abs < HOUR) text = `${Math.max(1, Math.round(abs / MINUTE))}m`;
  else if (abs < DAY) text = `${Math.round(abs / HOUR)}h`;
  else if (abs < 14 * DAY) text = `${Math.round(abs / DAY)}d`;
  else if (abs < 60 * DAY) text = `${Math.round(abs / (7 * DAY))}w`;
  else {
    return new Date(at).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
  }
  return delta < 0 ? `in ${text}` : text;
}

/** `1.2s`, `48s`, `3m 4s`, `2h 5m`. */
export function shortDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const VERBS: Record<string, string> = {
  put: "applied",
  patch: "updated",
  delete: "deleted",
  recover: "recovered",
  purge: "purged",
  reveal: "revealed",
  rewrap: "rewrapped",
};

export interface ActionDescription {
  /** Past tense, lower case: `applied`, `locked ReadOnly`. */
  verb: string;
  failed: boolean;
  /** The resource type the action was on, when it names one. */
  type: ResourceType | null;
}

/**
 * Reads the action strings activity and operations carry:
 * `Deniz.Web/sites/put`, `Deniz.Web/sites/put:failed`,
 * `locks/ReadOnly/put`, `locks/CanNotDelete/delete`.
 */
export function describeAction(action: string): ActionDescription {
  const failed = action.endsWith(":failed");
  const bare = failed ? action.slice(0, -":failed".length) : action;
  const parts = bare.split("/");
  const last = parts.at(-1) ?? bare;

  if (parts[0] === "locks" && parts.length === 3) {
    const level = parts[1] ?? "";
    return {
      verb: last === "delete" ? `unlocked ${level}` : `locked ${level}`,
      failed,
      type: null,
    };
  }

  const typeText = parts.slice(0, -1).join("/");
  const type = isResourceType(typeText) ? typeText : null;
  return { verb: VERBS[last] ?? last, failed, type };
}

/** The present-tense label for an operation's action: `Apply`, `Update`. */
export function operationVerb(action: string): string {
  // Vault actions carry a qualifier: `…/secrets/reveal:v1`.
  const last = (action.split("/").at(-1) ?? action).split(":")[0] ?? action;
  const verb: Record<string, string> = {
    put: "Apply",
    patch: "Update",
    delete: "Delete",
    recover: "Recover",
    purge: "Purge",
    reveal: "Reveal",
  };
  return verb[last] ?? last;
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** `0 B`, `812 B`, `4.1 KB`, `41 MB`, `2.3 GB`: one decimal below 10, none above. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < BYTE_UNITS.length - 1) {
    size /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || size >= 10 ? 0 : 1;
  return `${size.toFixed(digits)} ${BYTE_UNITS[unit]}`;
}
