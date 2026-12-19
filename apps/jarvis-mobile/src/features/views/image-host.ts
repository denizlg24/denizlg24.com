const OWNER_DOMAIN = "denizlg24.com";
const SCHEME = /^(https?):\/\//i;

interface Authority {
  scheme: "http" | "https";
  host: string;
  userinfo: boolean;
}

/** Parsed the way browsers do: `\` ends the authority, the last `@` ends userinfo. */
function authority(url: string): Authority | null {
  const trimmed = url.trim();
  const scheme = SCHEME.exec(trimmed);
  if (!scheme?.[1]) return null;
  const rest = trimmed.slice(scheme[0].length);
  const end = rest.search(/[/?#\\]/);
  const raw = end === -1 ? rest : rest.slice(0, end);
  const at = raw.lastIndexOf("@");
  const hostPort = at === -1 ? raw : raw.slice(at + 1);
  const host = hostPort.replace(/:\d*$/, "").toLowerCase().replace(/\.$/, "");
  if (!/^[a-z0-9.-]+$/.test(host) || host.startsWith(".")) return null;
  return {
    scheme: scheme[1].toLowerCase() === "https" ? "https" : "http",
    host,
    userinfo: at !== -1,
  };
}

/** The lowercase host of an http(s) URL; null for anything else. */
export function imageHost(url: string): string | null {
  return authority(url)?.host ?? null;
}

/** Only the owner's own hosts load without a tap; any other host can see who looks. */
export function isOwnerImage(url: string): boolean {
  const parsed = authority(url);
  if (parsed?.scheme !== "https" || parsed.userinfo) return false;
  return (
    parsed.host === OWNER_DOMAIN || parsed.host.endsWith(`.${OWNER_DOMAIN}`)
  );
}
