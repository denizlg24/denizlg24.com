/**
 * Android hands the router the same link the sign-in session was waiting for.
 * It is dealt with where it was asked for, so only a cold start moves.
 */
export function redirectSystemPath({
  path,
  initial,
}: {
  path: string;
  initial: boolean;
}): string | null {
  if (path.includes("oauth/callback")) return initial ? "/" : null;
  return path;
}
