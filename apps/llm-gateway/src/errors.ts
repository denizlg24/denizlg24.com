export type ErrorFamily = "openai" | "anthropic";

export class GatewayError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly options: { retryAfter?: number; type?: string } = {},
  ) {
    super(message);
    this.name = "GatewayError";
  }
}

function openaiType(status: number): string {
  if (status === 401) return "authentication_error";
  if (status === 429) return "rate_limit_error";
  return status >= 500 ? "server_error" : "invalid_request_error";
}

function anthropicType(status: number): string {
  switch (status) {
    case 400:
      return "invalid_request_error";
    case 401:
      return "authentication_error";
    case 403:
      return "permission_error";
    case 404:
      return "not_found_error";
    case 413:
      return "request_too_large";
    case 429:
      return "rate_limit_error";
    case 503:
    case 529:
      return "overloaded_error";
    default:
      return status < 500 ? "invalid_request_error" : "api_error";
  }
}

export function errorBody(error: GatewayError, family: ErrorFamily) {
  if (family === "anthropic") {
    return {
      type: "error",
      error: { type: anthropicType(error.status), message: error.message },
    };
  }
  return {
    error: {
      message: error.message,
      type: error.options.type ?? openaiType(error.status),
      code: error.code,
      param: null,
    },
  };
}

export function errorResponse(
  error: GatewayError,
  family: ErrorFamily,
  headers: Headers = new Headers(),
): Response {
  if (error.options.retryAfter !== undefined) {
    headers.set("retry-after", String(error.options.retryAfter));
  }
  return Response.json(errorBody(error, family), {
    status: error.status,
    headers,
  });
}
