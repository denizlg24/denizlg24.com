import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type {
  GithubIssueCommentEvent,
  GithubPushEvent,
} from "@repo/schemas/cloud";
import {
  deploySiteResponseSchema,
  type SiteResource,
  siteSchema,
} from "@repo/schemas/platform";

import {
  APP_SLUG,
  createDeployHost,
  INSTALLATION,
} from "./deploy-host.test-support";
import { FakeGithub, type FakeRepo } from "./fake-github.test-support";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * see `createDeployHost` for what is truncated and which boundaries are faked.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const FIRST = "a1".repeat(20);
const HEAD = "b2".repeat(20);
const FEATURE = "c3".repeat(20);
const STAGING = "d4".repeat(20);
const ZERO = "0".repeat(40);

const TREE = {
  "": ["package.json", "bun.lock"],
  "package.json": JSON.stringify({
    scripts: { build: "vite build" },
    dependencies: { vite: "5.0.0" },
  }),
  "bun.lock": "{}",
};

function repo(name: string): FakeRepo {
  return {
    owner: "denizlg24",
    name,
    pushedAt: "2026-12-01T00:00:00Z",
    branches: { main: HEAD, feature: FEATURE, staging: STAGING },
    trees: { main: TREE },
    commits: {
      [FIRST]: [],
      [HEAD]: [FIRST],
      [FEATURE]: [HEAD],
      [STAGING]: [HEAD],
    },
    pulls: { 7: { ref: "feature", sha: FEATURE } },
  };
}

describeDb("a site's production trigger", () => {
  const github = new FakeGithub([
    {
      id: INSTALLATION,
      login: "denizlg24",
      type: "User",
      selection: "all",
      suspendedAt: null,
      repos: [repo("props"), repo("shared")],
    },
  ]);
  const host = createDeployHost({
    databaseUrl: DATABASE_URL,
    group: "triggers",
    github,
  });

  beforeAll(async () => {
    await host.setUp();
  });

  afterAll(async () => {
    await host.tearDown();
  });

  async function read(site: string): Promise<SiteResource> {
    const response = await host.call(host.siteId(site));
    expect(response.status).toBe(200);
    return siteSchema.parse(await response.json());
  }

  async function trigger(site: string): Promise<string> {
    return (await read(site)).properties.productionTrigger;
  }

  async function patch(
    site: string,
    properties: Record<string, unknown>,
  ): Promise<void> {
    const { etag } = await read(site);
    await host.write(host.siteId(site), {
      method: "PATCH",
      body: { properties },
      headers: { "if-match": etag },
    });
  }

  describe("as a site property", () => {
    const INVALID = ["manual", "PUSH", "", null, true];

    test("a create without it is push", async () => {
      await host.createSite("plain", { name: "props" });
      expect(await trigger("plain")).toBe("push");
      expect((await host.target("plain")).productionTrigger).toBe("push");
    });

    test.each(["push", "pipeline"] as const)(
      "a create can set %s",
      async (value) => {
        const site = `set-${value}`;
        await host.createSite(
          site,
          { name: "props" },
          { productionTrigger: value },
        );
        expect(await trigger(site)).toBe(value);
        expect((await host.target(site)).productionTrigger).toBe(value);
      },
    );

    test("a patch sets it both ways and touches nothing else", async () => {
      await host.createSite("patched", { name: "props" });
      const before = (await read("patched")).properties;
      await patch("patched", { productionTrigger: "pipeline" });
      expect((await read("patched")).properties).toEqual({
        ...before,
        productionTrigger: "pipeline",
      });
      await patch("patched", { productionTrigger: "push" });
      expect((await read("patched")).properties).toEqual(before);
    });

    test("a patch or put that leaves it out keeps it", async () => {
      await host.createSite(
        "kept",
        { name: "props" },
        { productionTrigger: "pipeline" },
      );
      await patch("kept", { healthPath: "/up", autoDeploy: false });
      expect(await trigger("kept")).toBe("pipeline");
      await host.write(host.siteId("kept"), {
        method: "PUT",
        body: { properties: { healthPath: "/ready" } },
      });
      expect((await read("kept")).properties).toMatchObject({
        healthPath: "/ready",
        productionTrigger: "pipeline",
      });
    });

    test.each(INVALID)("a create with %p is 400", async (value) => {
      const response = await host.call(host.siteId("refused"), {
        method: "PUT",
        body: {
          properties: {
            projectSlug: "host-proj",
            repository: { owner: "denizlg24", name: "props" },
            productionTrigger: value,
          },
        },
      });
      expect(response.status).toBe(400);
      expect(host.pending).toHaveLength(0);
      expect((await host.call(host.siteId("refused"))).status).toBe(404);
    });

    test.each(INVALID)(
      "a patch to %p is 400 and changes nothing",
      async (value) => {
        const before = await read("set-pipeline");
        const response = await host.call(host.siteId("set-pipeline"), {
          method: "PATCH",
          body: { properties: { productionTrigger: value } },
          headers: { "if-match": before.etag },
        });
        expect(response.status).toBe(400);
        expect(host.pending).toHaveLength(0);
        expect(await read("set-pipeline")).toEqual(before);
      },
    );
  });

  describe("on GitHub events", () => {
    /*
     * Four sites on one repository, so every event reaches all of them and the
     * `push` site shows the event was handled.
     */
    const SITES = {
      push: {},
      pipeline: { productionTrigger: "pipeline" },
      "auto-off": { autoDeploy: false },
      "auto-off-pipeline": {
        autoDeploy: false,
        productionTrigger: "pipeline",
      },
    };
    type Site = keyof typeof SITES;
    const NAMES: Site[] = ["push", "pipeline", "auto-off", "auto-off-pipeline"];
    const ids = new Map<Site, string>();

    const repository = { name: "shared", owner: { login: "denizlg24" } };
    const installation = { id: INSTALLATION };

    beforeAll(async () => {
      for (const site of NAMES) {
        const id = await host.createSite(site, { name: "shared" }, SITES[site]);
        await host.addEnvironment(id, "staging", "staging");
        ids.set(site, id);
      }
    });

    function idOf(site: Site): string {
      const id = ids.get(site);
      if (id === undefined) throw new Error(`no site ${site}`);
      return id;
    }

    async function reset(): Promise<void> {
      for (const site of NAMES) await host.setHistory(idOf(site), []);
    }

    /** What each site has, as `<kind> <ref> <sha>`. */
    async function queued(): Promise<Record<Site, string[]>> {
      const of = async (site: Site) =>
        (await host.deploymentsOf(idOf(site))).map(
          (row) => `${row.kind} ${row.gitRef} ${row.gitSha}`,
        );
      return {
        push: await of("push"),
        pipeline: await of("pipeline"),
        "auto-off": await of("auto-off"),
        "auto-off-pipeline": await of("auto-off-pipeline"),
      };
    }

    async function deliver(event: string, payload: unknown): Promise<void> {
      const response = await host.deliver(event, payload);
      const text = await response.text();
      expect(`${response.status} ${text}`).toMatch(/^2\d\d /);
    }

    function push(
      branch: string,
      after: string,
      overrides: Partial<GithubPushEvent> = {},
    ): GithubPushEvent {
      return {
        ref: `refs/heads/${branch}`,
        before: FIRST,
        after,
        repository,
        installation,
        head_commit: { message: `push to ${branch}` },
        ...overrides,
      };
    }

    test("a push to the production branch deploys only the site that deploys on push", async () => {
      await reset();
      await deliver("push", push("main", HEAD));
      expect(await queued()).toEqual({
        push: [`production main ${HEAD}`],
        pipeline: [],
        "auto-off": [],
        "auto-off-pipeline": [],
      });
    });

    test("a force push to the production branch makes no difference", async () => {
      await reset();
      await deliver("push", push("main", HEAD, { forced: true }));
      const after = await queued();
      expect(after.push).toEqual([`production main ${HEAD}`]);
      expect(after.pipeline).toEqual([]);
    });

    test("a push to another branch builds the same preview as before", async () => {
      await reset();
      await deliver("push", push("feature", FEATURE, { before: ZERO }));
      const after = await queued();
      expect(after.push).toEqual([`preview feature ${FEATURE}`]);
      expect(after.pipeline).toEqual(after.push);
      expect(after["auto-off"]).toEqual([]);
      expect(after["auto-off-pipeline"]).toEqual([]);
    });

    test("a push to a routed branch still deploys its environment", async () => {
      await reset();
      await deliver("push", push("staging", STAGING, { before: ZERO }));
      const after = await queued();
      expect(after.push).toEqual([`environment staging ${STAGING}`]);
      expect(after.pipeline).toEqual(after.push);
      expect(after["auto-off"]).toEqual([]);
      expect(after["auto-off-pipeline"]).toEqual([]);
    });

    test("a deploy comment on a pull request builds every site alike", async () => {
      await reset();
      const comment: GithubIssueCommentEvent = {
        action: "created",
        repository,
        installation,
        issue: { number: 7, state: "open", pull_request: { url: null } },
        comment: {
          id: 99,
          body: `@${APP_SLUG} deploy`,
          user: { login: "denizlg24" },
          author_association: "OWNER",
        },
      };
      await deliver("issue_comment", comment);
      const after = await queued();
      expect(after.push).toEqual([`preview feature ${FEATURE}`]);
      expect(after.pipeline).toEqual(after.push);
    });

    test("a deploy comment naming the pipeline site builds that one", async () => {
      await reset();
      const comment: GithubIssueCommentEvent = {
        action: "created",
        repository,
        installation,
        issue: { number: 7, state: "open", pull_request: { url: null } },
        comment: {
          id: 100,
          body: `@${APP_SLUG} deploy pipeline`,
          user: { login: "denizlg24" },
          author_association: "OWNER",
        },
      };
      await deliver("issue_comment", comment);
      const after = await queued();
      expect(after.pipeline).toEqual([`preview feature ${FEATURE}`]);
      expect(after.push).toEqual([]);
    });

    test("a manual deploy of the production branch still goes to production", async () => {
      await reset();
      for (const site of ["pipeline", "auto-off-pipeline"] as const) {
        for (const body of [{}, { ref: "main" }]) {
          const response = await host.call(`${host.siteId(site)}/deploy`, {
            method: "POST",
            body,
          });
          expect(response.status).toBe(200);
          const { deploymentId, reused } = deploySiteResponseSchema.parse(
            await response.json(),
          );
          expect(reused).toBe(false);
          const row = (await host.deploymentsOf(idOf(site))).find(
            (entry) => entry.id === deploymentId,
          );
          expect([row?.kind, row?.gitSha]).toEqual(["production", HEAD]);
        }
      }
    });

    test("deleting a branch tears its previews down the same way, and nothing else", async () => {
      await reset();
      for (const site of ["push", "pipeline"] as const) {
        await host.setHistory(idOf(site), [
          { status: "ready", sha: HEAD, at: 0 },
          {
            status: "ready",
            kind: "preview",
            ref: "feature",
            sha: FEATURE,
            at: 10,
          },
          {
            status: "ready",
            kind: "preview",
            ref: "other",
            sha: FEATURE,
            at: 20,
          },
        ]);
      }
      await deliver(
        "push",
        push("feature", ZERO, {
          before: FEATURE,
          deleted: true,
          head_commit: null,
        }),
      );
      const states = async (site: Site) =>
        (await host.deploymentsOf(idOf(site))).map(
          (row) => `${row.gitRef} ${row.status}`,
        );
      const pipeline = await states("pipeline");
      expect(pipeline).not.toContain("feature ready");
      expect(pipeline.filter((row) => !row.startsWith("feature "))).toEqual([
        "main ready",
        "other ready",
      ]);
      expect(pipeline).toEqual(await states("push"));
    });

    test("switching a site back to push makes the next push deploy it", async () => {
      await reset();
      await patch("pipeline", { productionTrigger: "push" });
      await deliver("push", push("main", HEAD));
      expect((await queued()).pipeline).toEqual([`production main ${HEAD}`]);
      await patch("pipeline", { productionTrigger: "pipeline" });
      await reset();
      await deliver("push", push("main", HEAD));
      expect((await queued()).pipeline).toEqual([]);
    });
  });

  test("the fake GitHub answered every request the API made", () => {
    expect(github.unmatched).toEqual([]);
  });
});
