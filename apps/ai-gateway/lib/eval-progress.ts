interface Counts {
  total: number;
  /** Items that were scored. */
  completed: number;
  /** Items that errored; they are over as well. */
  failed: number;
}

/** Items a run is through with, scored or not. */
export function itemsDone(run: Counts): number {
  return run.completed + run.failed;
}

export function shareDone(run: Counts): number {
  return run.total > 0 ? Math.min(1, itemsDone(run) / run.total) : 0;
}

/** What is left at the pace so far; null before the first item and after the last. */
export function timeLeft(
  run: Counts & { startedAt: number | null },
  now: number,
): number | null {
  const done = itemsDone(run);
  if (run.startedAt === null || done === 0 || done >= run.total) return null;
  return (Math.max(0, now - run.startedAt) / done) * (run.total - done);
}
