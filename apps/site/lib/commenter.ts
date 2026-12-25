const COOKIE = "blog_commenter";
const YEAR = 365 * 86_400;

export interface Commenter {
  name: string;
  sessionId: string;
}

export function readCookie(name: string): string | null {
  const entry = document.cookie
    .split("; ")
    .find((part) => part.startsWith(`${name}=`));
  return entry ? decodeURIComponent(entry.slice(name.length + 1)) : null;
}

export function writeCookie(name: string, value: string, maxAge: number) {
  document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=${maxAge}; samesite=lax`;
}

/** Same cookie as before the split, so a pending comment stays its author's. */
export function getCommenter(): Commenter | null {
  try {
    const value: Partial<Commenter> = JSON.parse(readCookie(COOKIE) ?? "null");
    return value?.name && value.sessionId
      ? { name: value.name, sessionId: value.sessionId }
      : null;
  } catch {
    return null;
  }
}

export function rememberCommenter(name: string): Commenter {
  const commenter = {
    name,
    sessionId: getCommenter()?.sessionId ?? crypto.randomUUID(),
  };
  writeCookie(COOKIE, JSON.stringify(commenter), YEAR);
  return commenter;
}
