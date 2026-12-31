/** Trust is pinned to ids: a repository or account can be renamed or recreated under the same name. */
export const TRUSTED_REPOSITORY_ID = "1268692169";
export const TRUSTED_REPOSITORY_OWNER_ID = "112947911";

export interface GithubWorkspace {
  workspace: string;
  group: string;
  /** Equal to the workspace: one state per app. */
  site: string;
}

const SITES_BY_GROUP: Record<string, readonly string[]> = {
  platform: ["forge", "cloud", "storage", "auth", "mcp", "status"],
  denizlg24: [
    "denizlg24",
    "aznik",
    "site",
    "sandbox",
    "browser",
    "email-classifier",
    "speech",
  ],
  macros: ["macros", "macros-admin", "macros-vision"],
  nutrition: ["nutrition"],
  stockwatcher: ["stockwatcher", "stockwatcher-worker"],
  stream: ["stream", "stream-relay"],
  print: ["print"],
  sobra: ["sobra"],
  latex: ["latex"],
  envoy: ["envoy-web"],
  llms: ["llms", "ai-gateway"],
};

const WORKSPACES: ReadonlyMap<string, GithubWorkspace> = new Map(
  Object.entries(SITES_BY_GROUP).flatMap(([group, sites]) =>
    sites.map((site): [string, GithubWorkspace] => [
      site,
      { workspace: site, group, site },
    ]),
  ),
);

export function githubWorkspace(name: string): GithubWorkspace | null {
  return WORKSPACES.get(name) ?? null;
}
