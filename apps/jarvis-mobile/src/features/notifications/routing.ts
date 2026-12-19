/**
 * A notification's `url` as an in-app path: `jarvis://inbox?view=triage`
 * → `/inbox?view=triage`. Anything not ours is ignored.
 */
export function pathFromUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  const match = /^(?:jarvis|dashboard):\/\/(.*)$/.exec(url);
  if (!match) return null;
  return `/${match[1] ?? ""}`;
}
