/** `https://github.com/apps/<slug>/installations/new` -> `<slug>`; null for anything else. */
export function githubAppSlug(installUrl: string | null): string | null {
  if (installUrl === null) return null;
  let url: URL;
  try {
    url = new URL(installUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== "github.com") return null;
  const [, first, slug] = url.pathname.split("/");
  return first === "apps" && slug ? slug : null;
}

/**
 * Where GitHub configures one installation: organisation installations live
 * under the organisation's settings, every other account under the user's.
 */
export function githubInstallationSettingsUrl(installation: {
  installationId: number;
  accountLogin: string;
  accountType: string | null;
}): string {
  if (installation.accountType?.toLowerCase() === "organization") {
    return `https://github.com/organizations/${encodeURIComponent(installation.accountLogin)}/settings/installations/${installation.installationId}`;
  }
  return `https://github.com/settings/installations/${installation.installationId}`;
}

/** `all` -> `All repositories`, `selected` -> `Selected repositories`; anything else as given, `—` for null. */
export function repositorySelectionLabel(selection: string | null): string {
  if (selection === "all") return "All repositories";
  if (selection === "selected") return "Selected repositories";
  return selection ?? "—";
}

/** Repositories per installation id. Installations with none are absent. */
export function countByInstallation(
  repos: readonly { installationId: number }[],
): Map<number, number> {
  const counts = new Map<number, number>();
  for (const repo of repos) {
    counts.set(repo.installationId, (counts.get(repo.installationId) ?? 0) + 1);
  }
  return counts;
}
