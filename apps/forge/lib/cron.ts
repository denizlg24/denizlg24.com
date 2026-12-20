import { Cron } from "croner";

/** The API's ops scheduler is the authority: it builds `Cron` in UTC, so this does too. */
function build(expression: string): Cron {
  return new Cron(
    expression,
    { paused: true, timezone: "UTC" },
    () => undefined,
  );
}

/** Croner's complaint about an expression, or null when the scheduler accepts it. */
export function cronError(expression: string): string | null {
  try {
    build(expression.trim()).stop();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "Invalid cron expression";
  }
}

export function isValidCron(expression: string): boolean {
  return cronError(expression) === null;
}

/** The next `count` fire times after `from`; empty when invalid or never firing. */
export function nextCronRuns(
  expression: string,
  from: Date,
  count: number,
): Date[] {
  try {
    const cron = build(expression.trim());
    const runs = cron.nextRuns(count, from);
    cron.stop();
    return runs;
  } catch {
    return [];
  }
}
