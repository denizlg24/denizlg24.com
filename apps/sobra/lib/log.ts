/**
 * What went wrong, without what it went wrong on: a database error's own
 * message quotes every value of the query, which here is people's payments.
 */
export function reason(error: unknown): string {
  if (!(error instanceof Error)) return "unknown";
  const cause = error.cause;
  if (cause instanceof Error) {
    const code = "code" in cause ? ` ${String(cause.code)}` : "";
    return `${error.name}: ${cause.name}${code}`;
  }
  return `${error.name}: ${error.message.slice(0, 200)}`;
}
