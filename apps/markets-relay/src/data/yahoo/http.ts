import { AltUnavailable } from "../alt/types";

const USER_AGENT = "Mozilla/5.0";
const HOSTS = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];
const CRUMB_TTL_MS = 6 * 3_600_000;
const unavailable = () =>
  new AltUnavailable("Yahoo Finance is temporarily unavailable");
const notFound = () => new AltUnavailable("Symbol not found", 404, false);

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw unavailable();
  }
}

/** Raw Yahoo JSON from the first of its two query hosts that answers. */
export async function yahooJson(
  path: string,
  query: Record<string, string>,
): Promise<unknown> {
  for (const host of HOSTS) {
    const url = new URL(path, `https://${host}`);
    url.search = new URLSearchParams(query).toString();
    const response = await fetch(url, {
      headers: { "User-Agent": USER_AGENT },
      cache: "no-store",
      signal: AbortSignal.timeout(4500),
    }).catch(() => null);
    if (response?.status === 404) throw notFound();
    if (response?.ok) return readJson(response);
  }
  throw unavailable();
}

type Session = { cookie: string; crumb: string; at: number };
let session: Session | null = null;
let pending: Promise<Session> | null = null;

async function openSession(): Promise<Session> {
  const seed = await fetch("https://fc.yahoo.com", {
    headers: { "User-Agent": USER_AGENT },
    redirect: "manual",
    cache: "no-store",
    signal: AbortSignal.timeout(4500),
  }).catch(() => null);
  const cookie =
    seed?.headers
      .getSetCookie()
      .map((line) => line.split(";")[0])
      .join("; ") ?? "";
  if (!cookie) throw unavailable();
  const response = await fetch(
    "https://query1.finance.yahoo.com/v1/test/getcrumb",
    {
      headers: { "User-Agent": USER_AGENT, Cookie: cookie },
      cache: "no-store",
      signal: AbortSignal.timeout(4500),
    },
  ).catch(() => null);
  const crumb = (await response?.text())?.trim() ?? "";
  if (!response?.ok || !crumb || crumb.includes("<")) throw unavailable();
  return { cookie, crumb, at: Date.now() };
}

function ensureSession(refresh: boolean): Promise<Session> {
  if (!refresh && session && Date.now() - session.at < CRUMB_TTL_MS)
    return Promise.resolve(session);
  pending ??= openSession()
    .then((opened) => {
      session = opened;
      return opened;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

/** Like `yahooJson`, for endpoints that need a cookie and crumb (v7 options, quoteSummary). */
export async function yahooAuthedJson(
  path: string,
  query: Record<string, string>,
): Promise<unknown> {
  for (const refresh of [false, true]) {
    const current = await ensureSession(refresh);
    const url = new URL(path, "https://query2.finance.yahoo.com");
    url.search = new URLSearchParams({
      ...query,
      crumb: current.crumb,
    }).toString();
    const response = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Cookie: current.cookie },
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
    }).catch(() => null);
    if (!response) break;
    if (response.status === 404) throw notFound();
    if (response.ok) return readJson(response);
    if (response.status !== 401 && response.status !== 403) break;
  }
  throw unavailable();
}
