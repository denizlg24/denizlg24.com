export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function call(
  path: string,
  init?: RequestInit & { json?: object },
): Promise<Response> {
  const { json, ...rest } = init ?? {};
  let response: Response;
  try {
    response = await fetch(path, {
      ...rest,
      ...(json && {
        body: JSON.stringify(json),
        headers: { "content-type": "application/json" },
      }),
    });
  } catch (error) {
    if (error instanceof DOMException) throw error;
    throw new ApiError(0, "You seem to be offline");
  }
  if (response.ok) return response;
  const body: { error?: string } = await response.json().catch(() => ({}));
  throw new ApiError(
    response.status,
    body.error ?? "Something went wrong. Try again.",
  );
}

export async function getJson<T>(
  path: string,
  init?: RequestInit & { json?: object },
): Promise<T> {
  return (await call(path, init)).json();
}

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : "Something went wrong. Try again.";
