import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import {
  type GroupsManifest,
  groupsManifestSchema,
  type ManifestSite,
} from "./index";

const MANIFEST_PATH = join(
  import.meta.dir,
  "../../../../infra/platform/groups.yaml",
);
const TOP_LEVEL_NAME = /^[a-z][a-z0-9-]{1,62}$/;

async function loadManifest(): Promise<GroupsManifest> {
  const raw: unknown = Bun.YAML.parse(await Bun.file(MANIFEST_PATH).text());
  return groupsManifestSchema.parse(raw);
}

function siteName(site: ManifestSite): string {
  return site.as ?? site.target;
}

describe("infra/platform/groups.yaml", () => {
  test("parses with the manifest schema", async () => {
    const raw: unknown = Bun.YAML.parse(await Bun.file(MANIFEST_PATH).text());
    const result = groupsManifestSchema.safeParse(raw);
    expect(result.error?.issues ?? []).toEqual([]);
    expect(result.success).toBe(true);
  });

  test("declares 47 sites across all groups", async () => {
    const manifest = await loadManifest();
    const sites = Object.values(manifest.groups).reduce(
      (sum, group) => sum + group.sites.length,
      0,
    );
    expect(sites).toBe(47);
    expect(manifest.expected.targets).toBe(47);
  });

  test("declares speech as a site of the denizlg24 group", async () => {
    const manifest = await loadManifest();
    const names = manifest.groups.denizlg24?.sites.map(siteName) ?? [];
    expect(names).toContain("speech");
  });

  test("declares print as a site of the print group", async () => {
    const manifest = await loadManifest();
    const names = manifest.groups.print?.sites.map(siteName) ?? [];
    expect(names).toContain("print");
  });

  test("expects 56 projects and 62 active domains", async () => {
    const { expected } = await loadManifest();
    expect(expected.projects).toBe(56);
    expect(expected.activeDomains).toBe(62);
  });

  test("declares 35 legacy resources across all groups", async () => {
    const manifest = await loadManifest();
    const resources = Object.values(manifest.groups).reduce(
      (sum, group) => sum + group.resources.length,
      0,
    );
    expect(resources).toBe(35);
    expect(manifest.expected.resources).toBe(35);
  });

  test("includes the shortn-prod, shortn-staging and deep-dives groups", async () => {
    const names = Object.keys((await loadManifest()).groups);
    expect(names).toContain("shortn-prod");
    expect(names).toContain("shortn-staging");
    expect(names).toContain("deep-dives");
  });

  test("every group name matches the top-level name pattern", async () => {
    const names = Object.keys((await loadManifest()).groups);
    expect(names.filter((name) => !TOP_LEVEL_NAME.test(name))).toEqual([]);
  });

  test("no target is assigned to two groups", async () => {
    const manifest = await loadManifest();
    const keys = Object.values(manifest.groups).flatMap((group) =>
      group.sites.map((site) => `${site.project ?? ""}/${site.target}`),
    );
    expect(keys.filter((key, index) => keys.indexOf(key) !== index)).toEqual(
      [],
    );
  });

  test("no site name is declared in more than one group", async () => {
    const manifest = await loadManifest();
    const groupsByName = new Map<string, Set<string>>();
    for (const [group, { sites }] of Object.entries(manifest.groups)) {
      for (const site of sites) {
        const name = siteName(site);
        const groups = groupsByName.get(name) ?? new Set<string>();
        groupsByName.set(name, groups.add(group));
      }
    }
    const shared = [...groupsByName]
      .filter(([, groups]) => groups.size > 1)
      .map(([name, groups]) => `${name}: ${[...groups].join(", ")}`);
    expect(shared).toEqual([]);
  });

  test("no legacy resource is assigned to two groups", async () => {
    const manifest = await loadManifest();
    const keys = Object.values(manifest.groups).flatMap((group) =>
      group.resources.map((resource) => `${resource.kind}/${resource.name}`),
    );
    expect(keys.filter((key, index) => keys.indexOf(key) !== index)).toEqual(
      [],
    );
  });
});
