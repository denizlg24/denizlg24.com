/** The admin app: it owns the content and every API this host still answers. */
export function adminOrigin(): string {
  return (process.env.ADMIN_ORIGIN || "https://admin.denizlg24.com").replace(
    /\/+$/,
    "",
  );
}
