import {
  deployTargets,
  projects,
  resourceConnections,
  resources,
  users,
} from "@repo/cloud-core/db/schema";
import {
  agentDeploymentEnvSchema,
  type DatabaseResourceKind,
  type DeployEnvVarInput,
  type DeploymentKind,
  type DeploymentStatus,
  type ResourceConnectionScope,
} from "@repo/schemas/cloud";
import {
  formatResourceId,
  type ResourceType,
  type SettingValue,
} from "@repo/schemas/platform";
import { and, eq, isNull } from "drizzle-orm";

import {
  type createDeployHost,
  type DeploymentSeed,
  INSTALLATION,
} from "./deploy-host.test-support";
import { FakeGithub } from "./fake-github.test-support";

export const SHA = "2c".repeat(20);
const REPO = "app";

const DATABASE_TYPES: Record<DatabaseResourceKind, ResourceType> = {
  postgres: "Deniz.Data/postgresDatabases",
  mongodb: "Deniz.Data/mongoDatabases",
  redis: "Deniz.Data/redisCaches",
};

/** A repository with `main`, `staging` and `feature` branches. */
export function settingsGithub(): FakeGithub {
  const tree = {
    "": ["package.json", "bun.lock"],
    "package.json": JSON.stringify({
      scripts: { build: "vite build" },
      dependencies: { vite: "5.0.0" },
    }),
    "bun.lock": "{}",
  };
  return new FakeGithub([
    {
      id: INSTALLATION,
      login: "denizlg24",
      type: "User",
      selection: "all",
      suspendedAt: null,
      repos: [
        {
          owner: "denizlg24",
          name: REPO,
          pushedAt: "2026-12-01T00:00:00Z",
          branches: { main: SHA, staging: SHA, feature: SHA },
          trees: { main: tree, staging: tree, feature: tree },
          commits: { [SHA]: [] },
        },
      ],
    },
  ]);
}

export interface TestSite {
  name: string;
  targetId: string;
  projectId: string;
}

export interface TestDatabase {
  id: string;
  kind: DatabaseResourceKind;
  name: string;
  /** What the engine was told to create. */
  dbName: string;
  username: string;
  password: string;
  resourceId: string;
}

export interface TestSlot {
  kind: DeploymentKind;
  environmentId?: string;
}

export const plain = (value: string): SettingValue => ({
  kind: "plain",
  value,
});
export const template = (text: string): SettingValue => ({
  kind: "template",
  template: text,
});
export const resource = (
  name: string,
  property: Extract<SettingValue, { kind: "resource" }>["property"],
): SettingValue => ({ kind: "resource", resource: name, property });
export const secret = (vault: string, name: string): SettingValue => ({
  kind: "vault",
  vault,
  secret: name,
});

/** Sites, databases and settings on a deploy host, one project per site. */
export function createSettingsFixture(
  host: ReturnType<typeof createDeployHost>,
  group: string,
) {
  async function site(name: string): Promise<TestSite> {
    const [owner] = await host.db.select({ id: users.id }).from(users).limit(1);
    if (owner === undefined) throw new Error("no owner");
    const slug = `p-${name}`;
    const [project] = await host.db
      .insert(projects)
      .values({ name: slug, slug, ownerId: owner.id })
      .returning({ id: projects.id });
    if (project === undefined) throw new Error("no project");
    const targetId = await host.createSite(
      name,
      { name: REPO },
      { projectSlug: slug },
    );
    return { name, targetId, projectId: project.id };
  }

  /** Flips the column alone, for tests that are not about switching. */
  async function forceSource(
    { targetId }: TestSite,
    settingsSource: "legacy" | "platform",
  ): Promise<void> {
    await host.db
      .update(deployTargets)
      .set({ settingsSource })
      .where(eq(deployTargets.id, targetId));
  }

  function documentId({ name }: TestSite, document = "default"): string {
    return `${host.siteId(name)}/settings/${document}`;
  }

  async function putDocument(
    target: TestSite,
    values: Record<string, SettingValue>,
    document = "default",
  ): Promise<Response> {
    return await host.call(documentId(target, document), {
      method: "PUT",
      body: { properties: { values } },
    });
  }

  async function settings(
    target: TestSite,
    values: Record<string, SettingValue>,
    document = "default",
  ): Promise<void> {
    const response = await putDocument(target, values, document);
    if (!response.ok)
      throw new Error(`${response.status} ${await response.text()}`);
  }

  async function legacyVars(
    { targetId }: TestSite,
    vars: DeployEnvVarInput[],
  ): Promise<void> {
    const response = await host.forge(`/targets/${targetId}/env`, {
      method: "PUT",
      body: { vars },
    });
    if (!response.ok)
      throw new Error(`${response.status} ${await response.text()}`);
  }

  async function database(
    kind: DatabaseResourceKind,
    name: string,
    inGroup = group,
  ): Promise<TestDatabase> {
    const id = formatResourceId({
      group: inGroup,
      type: DATABASE_TYPES[kind],
      names: [name],
    });
    const before = host.engines[kind].provisioned.length;
    await host.write(id, { method: "PUT", body: {} });
    const created = host.engines[kind].provisioned.slice(before);
    const [target] = created;
    if (target === undefined || created.length !== 1)
      throw new Error(`expected one ${kind} database to be created`);
    const [row] = await host.db
      .select({ id: resources.id })
      .from(resources)
      .where(
        and(
          eq(resources.kind, kind),
          eq(resources.dbName, target.dbName),
          isNull(resources.deletedAt),
        ),
      );
    if (row === undefined) throw new Error(`no resource row for ${name}`);
    return {
      id,
      kind,
      name,
      dbName: target.dbName,
      username: target.username,
      password: target.password,
      resourceId: row.id,
    };
  }

  async function connect(
    { resourceId }: TestDatabase,
    { projectId }: TestSite,
    scopes: ResourceConnectionScope = "both",
    environmentId: string | null = null,
  ): Promise<void> {
    await host.db
      .insert(resourceConnections)
      .values({ resourceId, projectId, scopes, environmentId });
  }

  async function vaultSecret(
    vault: string,
    name: string,
    value: string,
  ): Promise<void> {
    const path = `/resourceGroups/${group}/providers/Deniz.KeyVault/vaults/${vault}`;
    await host.write(path, { method: "PUT", body: {} });
    await host.write(`${path}/secrets/${name}`, {
      method: "PUT",
      body: { value },
    });
  }

  function seed(
    slot: TestSlot,
    status: DeploymentStatus,
    at: number,
  ): DeploymentSeed {
    return {
      kind: slot.kind,
      environmentId: slot.environmentId ?? null,
      status,
      sha: SHA,
      at,
      prNumber: slot.kind === "preview" ? 7 : null,
    };
  }

  /** The agent's answer for a deployment of `slot` that is being built. */
  async function fetchEnv(
    { targetId }: TestSite,
    slot: TestSlot,
  ): Promise<Response> {
    const [id] = await host.setHistory(targetId, [seed(slot, "building", 0)]);
    if (id === undefined) throw new Error("no deployment");
    return await host.agentEnv(id);
  }

  async function env(
    target: TestSite,
    slot: TestSlot = { kind: "production" },
  ): Promise<Record<string, string>> {
    const response = await fetchEnv(target, slot);
    const text = await response.text();
    if (!response.ok) throw new Error(`${response.status} ${text}`);
    return agentDeploymentEnvSchema.parse(JSON.parse(text)).env;
  }

  return {
    connect,
    database,
    documentId,
    env,
    fetchEnv,
    forceSource,
    legacyVars,
    putDocument,
    seed,
    settings,
    site,
    vaultSecret,
  };
}
