/** A refusal the caller can act on; anything else is a 500. */
export class AgentError extends Error {
  constructor(
    readonly status: 400 | 401 | 404 | 409 | 413 | 415 | 422 | 502 | 503 | 507,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AgentError";
  }
}
