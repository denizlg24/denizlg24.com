import type { z } from "zod";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

const MESSAGES: Record<string, string> = {
  category_taken: "That category is already in another budget",
  name_taken: "That name is already used",
  date_out_of_range: "Pick a date in the last two years",
  unknown_currency: "Pick another currency",
  unknown_bank: "That bank is not available right now",
  banks_not_configured: "Banks cannot be connected right now",
  still_syncing: "Your bank is still being read. Try again in a minute",
  finder_unavailable: "Bills cannot be looked for right now. Try again later",
  not_found: "That is no longer here",
  unknown_push_service: "This browser cannot get notifications",
};

export function explain(error: Error): string {
  if (error instanceof ApiError) {
    return MESSAGES[error.code] ?? "That did not work. Try again";
  }
  return "No connection. Try again";
}

async function send(
  path: string,
  init?: { method: string; body?: object },
): Promise<Response> {
  const response = await fetch(`/api/v1/${path}`, {
    method: init?.method ?? "GET",
    ...(init?.body
      ? {
          body: JSON.stringify(init.body),
          headers: { "Content-Type": "application/json" },
        }
      : {}),
  });
  if (response.ok) return response;
  if (response.status === 401) window.location.assign("/sign-in");
  const body: { error?: string } = await response.json().catch(() => ({}));
  if (body.error === "needs_name") window.location.assign("/welcome");
  throw new ApiError(response.status, body.error ?? "failed");
}

export async function read<S extends z.ZodType>(
  path: string,
  schema: S,
  init?: { method: string; body?: object },
): Promise<z.infer<S>> {
  return schema.parse(await (await send(path, init)).json());
}

export async function write(
  path: string,
  method: "POST" | "PATCH" | "DELETE",
  body?: object,
): Promise<void> {
  await send(path, { method, body });
}
