const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** `now`, `4m`, `3h`, `6d`, `2w`, then a date; `in 3d` for the future. */
export function shortAge(iso: string, now: number): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "—";
  const delta = now - at;
  const abs = Math.abs(delta);
  if (abs < 45_000) return "now";
  let text: string;
  if (abs < HOUR) text = `${Math.max(1, Math.round(abs / MINUTE))}m`;
  else if (abs < DAY) text = `${Math.round(abs / HOUR)}h`;
  else if (abs < 14 * DAY) text = `${Math.round(abs / DAY)}d`;
  else if (abs < 60 * DAY) text = `${Math.round(abs / (7 * DAY))}w`;
  else {
    return new Date(at).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year:
        new Date(at).getFullYear() === new Date(now).getFullYear()
          ? undefined
          : "numeric",
    });
  }
  return delta < 0 ? `in ${text}` : text;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function timeOf(iso: string | null): number | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  return Number.isNaN(at) ? null : at;
}

/** The host of a URL for display, or the URL itself when it does not parse. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export const DAY_MS = DAY;
