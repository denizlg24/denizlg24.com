const compact = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const whole = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });

export type Unit =
  | "count"
  | "ms"
  | "percent"
  | "rate"
  | "usd"
  | "celsius"
  | "watts"
  | "gigabytes"
  | "score";

export function count(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return Math.abs(value) < 10_000 ? whole.format(value) : compact.format(value);
}

export function exact(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : whole.format(value);
}

export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 10) return `${seconds.toFixed(2)} s`;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.floor(seconds % 60);
  if (minutes < 60) return `${minutes}m ${rest}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

export function usd(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  if (value === 0) return "$0";
  if (value < 0.0001) return "<$0.0001";
  if (value < 0.01) return `$${value.toFixed(4)}`;
  if (value < 1) return `$${value.toFixed(3)}`;
  return `$${value.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** A 0 to 1 share. */
export function percent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value))
    return "—";
  const points = value * 100;
  return `${points > 0 && points < 10 ? points.toFixed(1) : Math.round(points)}%`;
}

export function rate(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value))
    return "—";
  return value < 100 ? value.toFixed(1) : whole.format(value);
}

export function score(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

export function formatUnit(value: number, unit: Unit): string {
  switch (unit) {
    case "count":
      return count(value);
    case "ms":
      return duration(value);
    case "percent":
      return percent(value);
    case "rate":
      return `${rate(value)}/s`;
    case "usd":
      return usd(value);
    case "celsius":
      return `${Math.round(value)} °C`;
    case "watts":
      return `${Math.round(value)} W`;
    case "gigabytes":
      return `${value.toFixed(1)} GB`;
    case "score":
      return score(value);
  }
}

/** Short enough for an axis: one number, one unit. */
export function axisUnit(value: number, unit: Unit): string {
  if (unit === "rate") return count(value);
  if (unit === "gigabytes") return `${Math.round(value)} GB`;
  if (unit !== "ms") return formatUnit(value, unit);
  if (value === 0) return "0";
  if (value < 1000) return `${Math.round(value)}ms`;
  const seconds = value / 1000;
  const trim = (amount: number) =>
    amount < 10
      ? String(Number(amount.toFixed(1)))
      : String(Math.round(amount));
  return seconds < 180 ? `${trim(seconds)}s` : `${trim(seconds / 60)}m`;
}

/** `now`, `12s`, `4m`, `3h`, `2d`, `in 5h`; a date past two months. */
export function shortAge(at: number, now: number): string {
  const ahead = at > now;
  const seconds = Math.abs(now - at) / 1000;
  const text =
    seconds < 45
      ? ahead
        ? "<1m"
        : seconds < 1
          ? "now"
          : `${Math.round(seconds)}s`
      : seconds < 3600
        ? `${Math.max(1, Math.round(seconds / 60))}m`
        : seconds < 86_400
          ? `${Math.round(seconds / 3600)}h`
          : seconds < 60 * 86_400
            ? `${Math.round(seconds / 86_400)}d`
            : `${Math.round(seconds / (30 * 86_400))}mo`;
  return ahead ? `in ${text}` : text;
}

/** Tokens per second; null without both numbers. */
export function tokensPerSecond(
  tokens: number | null,
  ms: number | null,
): number | null {
  return tokens !== null && ms ? (tokens / ms) * 1000 : null;
}

export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  const step = Math.min(
    units.length - 1,
    Math.floor(Math.log2(Math.max(bytes, 1)) / 10),
  );
  const value = bytes / 1024 ** step;
  return `${value < 10 && step > 0 ? value.toFixed(1) : Math.round(value)} ${units[step]}`;
}
