export function loginHref(
  returnTo: string,
  params: Record<string, string> = {},
) {
  const url = new URL("/login", window.location.origin);
  url.searchParams.set("returnTo", returnTo);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}
