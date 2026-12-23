import "server-only";

const isDev = process.env.NODE_ENV !== "production";

export function publicUrl(): string {
  return (
    process.env.LLMS_PUBLIC_URL ??
    (isDev ? "http://localhost:3014" : "https://ai-gateway.denizlg24.com")
  );
}

/** The gateway's public base, as the snippets show it. */
export function apiUrl(): string {
  return (process.env.LLMS_API_URL ?? "https://llms.denizlg24.com").replace(
    /\/+$/,
    "",
  );
}
