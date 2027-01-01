export function isNewer(candidate: string, installed: string) {
  if (!/^\d+\.\d+\.\d+$/.test(installed) || !/^\d+\.\d+\.\d+$/.test(candidate))
    return false;
  const current = installed.split(".").map(Number);
  for (const [index, n] of candidate.split(".").map(Number).entries()) {
    const old = current[index] ?? 0;
    if (n !== old) return n > old;
  }
  return false;
}
