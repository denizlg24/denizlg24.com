/** Where visitors read the public site. */
export function publicSiteUrl(): string {
  return (
    process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, "") ||
    "https://denizlg24.com"
  );
}

/**
 * Where the admin answers. `WEB_PUBLIC_URL` also decides the sign-in redirect,
 * so the two cannot disagree; until it is set both are the public site.
 */
export function adminSiteUrl(): string {
  return process.env.WEB_PUBLIC_URL?.replace(/\/+$/, "") || publicSiteUrl();
}
