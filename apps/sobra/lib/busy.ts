const held = globalThis as typeof globalThis & {
  sobraBusy?: Map<string, number>;
};

/** On `globalThis`: each route may be given its own copy of this module. */
const working = () => {
  held.sobraBusy ??= new Map();
  return held.sobraBusy;
};

/**
 * A synced bank still has its payments to sort, which takes the models some
 * seconds. Clients poll while someone is busy, so they see the sorted result.
 */
export async function whileBusy<T>(
  subject: string,
  work: () => Promise<T>,
): Promise<T> {
  const counts = working();
  counts.set(subject, (counts.get(subject) ?? 0) + 1);
  try {
    return await work();
  } finally {
    const left = (counts.get(subject) ?? 1) - 1;
    if (left > 0) counts.set(subject, left);
    else counts.delete(subject);
  }
}

export function isBusy(subject: string): boolean {
  return working().has(subject);
}
