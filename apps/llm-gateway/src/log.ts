// Messages only, never request bodies or keys: driver errors carry the bound
// parameters of the statement that failed.
export function logError(context: string, error: unknown): void {
  console.error(`[llm-gateway] ${context}: ${describeError(error)}`);
}

export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  const cause = error.cause instanceof Error ? error.cause : undefined;
  if (cause) return cause.message;
  return error.message.split("\n")[0]?.slice(0, 300) ?? error.name;
}
