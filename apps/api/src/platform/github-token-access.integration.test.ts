import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import {
  authUser,
  deployments,
  deployTargets,
  projects,
  rmActivity,
  rmOperations,
  rmResourceGroups,
  rmResources,
  tfStateLocks,
  tfStateVersions,
  users,
} from "@repo/cloud-core/db/schema";
import type { DeployProductionTrigger } from "@repo/schemas/cloud";
import {
  acceptedWriteSchema,
  deploymentFeedItemSchema,
  deploySiteResponseSchema,
  formatResourceId,
  GITHUB_TOKEN_PROFILES,
  GITHUB_WITHHELD_VALUE,
  type GithubTokenProfile,
  operationSchema,
  parentResourceType,
  platformErrorResponseSchema,
  RESOURCE_TYPES,
  resourceSchema,
  resourceTypeSegments,
  type SettingValue,
  settingsSchema,
  siteSchema,
} from "@repo/schemas/platform";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import {
  API,
  type Credential,
  githubActionsHarness,
  MINUTE_MS,
  type Minted,
  outcome,
  ZONE,
} from "./github-actions.test-support";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth, registry, project, deploy, vault and tfstate tables are truncated.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const FORBIDDEN = "403 GITHUB_TOKEN_FORBIDDEN";
const REFERENCE = "403 SETTING_REFERENCE_NOT_ALLOWED";
const REPOSITORY_CHANGE = "403 REPOSITORY_CHANGE_NOT_ALLOWED";
const SITE_PROPERTY = "403 SITE_PROPERTY_NOT_ALLOWED";
const WITHHELD = "Withheld from CI tokens";
const CANARY = "canary-5f1c9e";

const G = "/resourceGroups/macros";
const siteId = (name: string, group = "macros") =>
  formatResourceId({ group, type: "Deniz.Web/sites", names: [name] });
const S = siteId("macros");
const SETTINGS = `${S}/settings/default`;
const HOST = `macros-ci.${ZONE}`;
const DOMAIN = `${S}/domains/${HOST}`;
const STATE = "/tfstate/macros";
const DEV_STATE = "/tfstate/macros--dev";
const DEV_ENVIRONMENT = `${S}/environments/dev`;
const DATA = [
  `${G}/providers/Deniz.Data/postgresDatabases/macros-db`,
  `${G}/providers/Deniz.Data/mongoDatabases/macros-mongo`,
  `${G}/providers/Deniz.Data/redisCaches/macros-redis`,
  `${G}/providers/Deniz.Storage/buckets/macros-bucket`,
  `${G}/providers/Deniz.Search/meiliIndexes/macros-index`,
  `${G}/providers/Deniz.KeyVault/vaults/macros-kv`,
];
const METHODS = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "LOCK",
  "UNLOCK",
];

const both: GithubTokenProfile[] = ["plan", "apply"];
const apply: GithubTokenProfile[] = ["apply"];
const dev: GithubTokenProfile[] = ["dev"];
/** Both authenticate by the OIDC token in their body, not by a bearer. */
const TOKEN_IN_BODY = [
  "/platform/v1/auth/github",
  "/platform/v1/auth/github/approve",
];
/** Authenticates by picron's one-use ticket alone, outside every session guard. */
const SCHEDULER_EXEC = /^\/platform\/v1\/internal\/scheduler\/.*\/exec$/;

/** The allowlist of the spec, for the workspace `macros`. */
const ALLOWLIST: [string[], string, GithubTokenProfile[]][] = [
  [["GET"], G, both],
  [["GET"], S, both],
  [["GET"], SETTINGS, both],
  [["GET"], DOMAIN, both],
  ...DATA.map((path): [string[], string, GithubTokenProfile[]] => [
    ["GET"],
    path,
    both,
  ]),
  [["GET", "LOCK", "UNLOCK"], STATE, both],
  [["POST", "PUT"], `${STATE}/lock`, both],
  [["POST", "PUT"], `${STATE}/unlock`, both],
  [["POST"], STATE, apply],
  [["PUT", "PATCH"], S, apply],
  [["PUT", "PATCH", "DELETE"], SETTINGS, apply],
  [["PUT", "PATCH", "DELETE"], DOMAIN, apply],
  [["POST"], `${S}/deploy`, ["apply", "dev"]],
  [["GET", "POST", "LOCK", "UNLOCK"], DEV_STATE, dev],
  [["POST", "PUT"], `${DEV_STATE}/lock`, dev],
  [["POST", "PUT"], `${DEV_STATE}/unlock`, dev],
  [["GET", "PUT"], DEV_ENVIRONMENT, dev],
];

/** Reads whose answer depends on the record, covered by their own tests. */
const runtimeReads: Record<GithubTokenProfile, RegExp> = {
  plan: /^$/,
  apply: /^\/(deployments|operations)\/[^/]+$/,
  dev: /^\/deployments\/[^/]+$/,
};

/** `{host}` and `{name}` are wildcards; every other path is exact. */
function covers(known: string, path: string): boolean {
  if (known !== DOMAIN && !DATA.includes(known)) return known === path;
  const parent = known.slice(0, known.lastIndexOf("/") + 1);
  return (
    path.startsWith(parent) &&
    path.length > parent.length &&
    !path.slice(parent.length).includes("/")
  );
}

function allowed(
  profile: GithubTokenProfile,
  method: string,
  path: string,
): boolean {
  return ALLOWLIST.some(
    ([methods, allowedPath, profiles]) =>
      covers(allowedPath, path) &&
      methods.includes(method) &&
      profiles.includes(profile),
  );
}

/** Odd whitespace, non-ASCII and platform-looking fields must all survive. */
function stateDocument(serial: number): string {
  return `{\n  "version": 4,\n    "serial": ${serial},  "lineage": "6a1f-ünï",\n  "id": "${S}", "type": "Deniz.Web/sites", "properties": {"undeclared": "${CANARY}"},\n  "error": {"code": "X", "message": "kept"}, "provisioningError": {"code": "Y", "message": "kept"},\n  "outputs": {}, "resources": []\n}\n`;
}

function lockInfo(id: string, extra: Record<string, string> = {}) {
  return {
    ID: id,
    Operation: "OperationTypeApply",
    Info: "",
    Who: "deniz@mac",
    Version: "1.11.0",
    Created: "2026-12-03T10:00:00.000000Z",
    Path: "",
    ...extra,
  };
}

const plain = (value: string): SettingValue => ({ kind: "plain", value });
const secretRef = (vault: string, secret: string): SettingValue => ({
  kind: "vault",
  vault,
  secret,
});

describeDb("GitHub Actions tokens under /platform/v1", () => {
  const h = githubActionsHarness(DATABASE_URL);
  const owner: Credential = { kind: "owner" };
  let plan: Minted;
  let applier: Minted;
  let developer: Minted;

  const holder = (profile: GithubTokenProfile): Minted =>
    ({ plan, apply: applier, dev: developer })[profile];

  async function send(
    as: Credential,
    method: string,
    path: string,
    body?: object | string,
    headers?: Record<string, string>,
  ): Promise<Response> {
    return await h.call(path, { method, body, as, headers });
  }

  async function result(...args: Parameters<typeof send>): Promise<string> {
    return await outcome(await send(...args));
  }

  async function etagOf(path: string): Promise<string> {
    const response = await h.call(path);
    if (!response.ok) throw new Error(`no etag: ${response.status} ${path}`);
    return resourceSchema.parse(await response.json()).etag;
  }

  /** A write carrying the current etag. */
  async function conditional(
    as: Credential,
    method: string,
    path: string,
    body?: object,
  ): Promise<Response> {
    return await send(as, method, path, body, {
      "if-match": await etagOf(path),
    });
  }

  async function createSite(name: string, group: string): Promise<void> {
    await h.ownerWrite(siteId(name, group), {
      properties: {
        projectSlug: group,
        repository: { owner: "denizlg24", name: "denizlg24.com" },
      },
    });
  }

  async function siteRow(name: string) {
    const [row] = await h.db
      .select()
      .from(rmResources)
      .where(
        and(
          eq(rmResources.type, "Deniz.Web/sites"),
          eq(rmResources.name, name),
          isNull(rmResources.deletedAt),
        ),
      );
    if (row === undefined) throw new Error(`no site ${name}`);
    return row;
  }

  async function target(name: string) {
    const [row] = await h.db
      .select()
      .from(deployTargets)
      .where(eq(deployTargets.name, name));
    if (row === undefined) throw new Error(`no target ${name}`);
    return row;
  }

  async function deploymentOf(name: string): Promise<string> {
    const [row] = await h.db
      .select({ id: deployments.id })
      .from(deployments)
      .where(eq(deployments.targetId, (await target(name)).id));
    if (row === undefined) throw new Error(`no deployment of ${name}`);
    return row.id;
  }

  async function plantOperation(targetId: string): Promise<string> {
    const [row] = await h.db
      .insert(rmOperations)
      .values({
        target: targetId,
        groupName: "macros",
        action: "sites/write",
        status: "Failed",
        caller: "terraform",
        error: { code: "PROVISION_FAILED", message: `boom ${CANARY}` },
        endedAt: new Date(),
      })
      .returning({ id: rmOperations.id });
    if (row === undefined) throw new Error("no operation");
    return row.id;
  }

  async function heldLock(workspace = "macros"): Promise<string | null> {
    const [row] = await h.db
      .select({ lockId: tfStateLocks.lockId })
      .from(tfStateLocks)
      .where(eq(tfStateLocks.workspace, workspace));
    return row?.lockId ?? null;
  }

  beforeAll(async () => {
    await h.reset();
    for (const group of [
      "platform",
      "macros",
      "stockwatcher",
      "stream",
      "denizlg24",
    ])
      await h.ownerWrite(`/resourceGroups/${group}`, {});
    for (const slug of ["platform", "macros", "stockwatcher"])
      await h.db
        .insert(projects)
        .values({ name: slug, slug, ownerId: h.ownerId() });
    for (const [group, secrets] of [
      ["platform", ["shared", "other"]],
      ["macros", ["db-url", "api-key"]],
      ["denizlg24", ["token"]],
    ] as const) {
      const vault = `/resourceGroups/${group}/providers/Deniz.KeyVault/vaults/${group}-kv`;
      await h.ownerWrite(vault, {});
      for (const secret of secrets)
        await h.ownerWrite(`${vault}/secrets/${secret}`, { value: CANARY });
    }
    await createSite("macros", "macros");
    await createSite("macros-admin", "macros");
    await createSite("stockwatcher", "stockwatcher");
    await createSite("mcp", "platform");
    await h.ownerWrite(DOMAIN, { properties: { hostname: HOST } });

    const [group] = await h.db
      .select()
      .from(rmResourceGroups)
      .where(eq(rmResourceGroups.name, "macros"));
    if (group === undefined) throw new Error("no macros group");
    const engine = { server: "shared", placement: "platform", username: null };
    const planted: [string, string, Record<string, unknown>][] = [
      [
        "Deniz.Data/postgresDatabases",
        "macros-db",
        { ...engine, database: "proj_macros" },
      ],
      [
        "Deniz.Data/mongoDatabases",
        "macros-mongo",
        { ...engine, database: "macros" },
      ],
      [
        "Deniz.Data/redisCaches",
        "macros-redis",
        { ...engine, keyPrefix: "macros:" },
      ],
      ["Deniz.Storage/buckets", "macros-bucket", { bucket: "macros-bucket" }],
      [
        "Deniz.Search/meiliIndexes",
        "macros-index",
        { indexPrefix: "macros", keyUid: null },
      ],
      [
        "Deniz.Web/sites",
        "macros-vision",
        (await siteRow("macros")).properties,
      ],
    ];
    await h.db.insert(rmResources).values(
      planted.map(([type, name, properties]) => ({
        groupId: group.id,
        type,
        name,
        properties: { ...properties, undeclared: CANARY },
        provisioningState: "Failed" as const,
        provisioningError: {
          code: "PROVISION_FAILED",
          message: `password=${CANARY}`,
        },
        createdBy: "portal" as const,
        lastModifiedBy: "portal" as const,
      })),
    );
    plan = await h.mint("plan", "macros");
    applier = await h.mint("apply", "macros");
    developer = await h.mint("dev", "macros");
  });

  beforeEach(async () => {
    await h.db.delete(tfStateLocks);
  });

  afterEach(() => {
    setSystemTime();
  });

  afterAll(async () => {
    await h.close();
  });

  describe("authentication", () => {
    test("an unknown token is 401", async () => {
      const as: Credential = { kind: "ci", token: `dzg_${"x".repeat(43)}` };
      expect(await result(as, "GET", S)).toBe("401 INVALID_ACCESS_TOKEN");
    });

    test("a token works until its 15 minutes are over and is 401 after", async () => {
      const { as } = await h.mint("plan", "macros");
      const start = Date.now();
      setSystemTime(new Date(start + 14 * MINUTE_MS));
      expect(await result(as, "GET", S)).toBe("200");
      setSystemTime(new Date(start + 15 * MINUTE_MS + 2_000));
      expect(await result(as, "GET", S)).toBe("401 INVALID_ACCESS_TOKEN");
    });

    test("a token is refused while no active superuser owns the platform", async () => {
      const { as } = await h.mint("plan", "macros");
      const setOwner = async (status: "active" | "pending") => {
        await h.db.update(users).set({ status });
        await h.db.update(authUser).set({ status });
      };
      await setOwner("pending");
      try {
        expect((await send(as, "GET", S)).status).toBe(401);
      } finally {
        await setOwner("active");
      }
      expect(await result(as, "GET", S)).toBe("200");
    });

    for (const caller of ["terraform", "cli"]) {
      test(`x-platform-caller ${caller} is accepted`, async () => {
        expect(
          await result(plan.as, "GET", S, undefined, {
            "x-platform-caller": caller,
          }),
        ).toBe("200");
      });
    }

    for (const caller of [
      "portal",
      "mcp",
      "agent",
      "system",
      "backfill",
      "Terraform",
      "terraform, portal",
      "nonsense",
    ]) {
      test(`x-platform-caller "${caller}" is refused`, async () => {
        expect(
          await result(applier.as, "GET", S, undefined, {
            "x-platform-caller": caller,
          }),
        ).toBe(FORBIDDEN);
      });
    }
  });

  describe("the allowlist", () => {
    for (const profile of both) {
      for (const path of [G, S, DOMAIN, ...DATA]) {
        test(`${profile} reads ${path}`, async () => {
          expect(await result(holder(profile).as, "GET", path)).toBe("200");
        });
      }
    }

    for (const profile of GITHUB_TOKEN_PROFILES) {
      test(`${profile} is refused every other method on the paths it knows`, async () => {
        const accepted: string[] = [];
        const paths = new Set(ALLOWLIST.map(([, path]) => path));
        for (const path of paths) {
          for (const method of METHODS) {
            if (allowed(profile, method, path)) continue;
            const body = ["GET", "HEAD"].includes(method) ? undefined : {};
            const response = await send(holder(profile).as, method, path, body);
            const got =
              method === "HEAD"
                ? `${response.status}`
                : await outcome(response);
            if (got !== (method === "HEAD" ? "403" : FORBIDDEN))
              accepted.push(`${method} ${path} -> ${got}`);
          }
        }
        expect(accepted).toEqual([]);
      });

      test(`${profile} is refused every registered route outside the allowlist`, async () => {
        const routes = h.app.routes.filter(
          ({ path }) =>
            path.startsWith("/platform/v1/") &&
            !path.includes("*") &&
            !TOKEN_IN_BODY.includes(path) &&
            !SCHEDULER_EXEC.test(path),
        );
        const patterns = new Set(
          routes.map(({ method, path }) => `${method} ${path}`),
        );
        expect(patterns.size).toBeGreaterThan(40);

        const requests = new Set<string>();
        for (const { method, path } of routes) {
          const relative = path.slice("/platform/v1".length);
          for (const concrete of concretePaths(relative)) {
            for (const verb of method === "ALL" ? METHODS : [method])
              requests.add(`${verb} ${concrete}`);
          }
        }
        const mismatches: string[] = [];
        let checked = 0;
        for (const request of requests) {
          const [method = "", path = ""] = request.split(" ");
          if (allowed(profile, method, path)) continue;
          if (method === "GET" && runtimeReads[profile].test(path)) continue;
          checked += 1;
          const response = await send(
            holder(profile).as,
            method,
            path,
            ["GET", "HEAD"].includes(method) ? undefined : {},
          );
          const got =
            method === "HEAD" ? `${response.status}` : await outcome(response);
          if (got !== (method === "HEAD" ? "403" : FORBIDDEN))
            mismatches.push(`${request} -> ${got}`);
        }
        expect(checked).toBeGreaterThan(patterns.size / 2);
        expect(mismatches).toEqual([]);
      }, 60_000);
    }

    for (const profile of both) {
      for (const [label, path] of [
        ["another workspace's state", "/tfstate/stockwatcher"],
        ["a state whose name this one starts", "/tfstate/macros-admin"],
        ["a sibling site", siteId("macros-admin")],
        ["a sibling's settings", `${siteId("macros-admin")}/settings/default`],
        ["another group", "/resourceGroups/stockwatcher"],
        ["another group's site", siteId("stockwatcher", "stockwatcher")],
        [
          "another group's vault",
          "/resourceGroups/platform/providers/Deniz.KeyVault/vaults/platform-kv",
        ],
        ["the group list", "/resourceGroups"],
        ["the group's resources", `${G}/resources`],
        [
          "the vault's secrets",
          `${G}/providers/Deniz.KeyVault/vaults/macros-kv/secrets`,
        ],
        [
          "a vault secret",
          `${G}/providers/Deniz.KeyVault/vaults/macros-kv/secrets/db-url`,
        ],
        ["access tokens", "/accessTokens"],
        ["the operation list", "/operations"],
        ["a path nothing serves", "/not-a-route"],
      ] as const) {
        test(`${profile} is refused ${label}`, async () => {
          expect(await result(holder(profile).as, "GET", path)).toBe(FORBIDDEN);
        });
      }

      for (const path of [
        "/tfstate/%6dacros",
        "/tfstate/macros%2Flock",
        "/tfstate/macros%00",
        "/tfstate/macros/",
        "/tfstate//macros",
        "/tfstate/macros/../stockwatcher",
        "/tfstate/macros/%2e%2e/stockwatcher",
        "/tfstate/macros/..%2fstockwatcher",
        "/tfstate/macros;x",
        "/tfstate/MACROS",
        `${G}/`,
        `${S}/`,
        `${S}/domains/..`,
        `${S}/domains/%2e%2e%2fsettings`,
        `${S}/domains/a%2Fb`,
        `${S}/domains/${HOST.replace("m", "%6d")}`,
        `${S}/../macros-admin`,
        `${S}/%2e%2e/macros-admin`,
        `${S}%2fdeploy`,
        `${G}/providers/Deniz%2EWeb/sites/macros`,
        `${G}/providers/Deniz.Data/postgresDatabases/macros-db%2f..%2fx`,
      ]) {
        test(`${profile} is refused the path trick ${path}`, async () => {
          expect(await result(holder(profile).as, "GET", path)).toBe(FORBIDDEN);
        });
      }

      for (const path of [
        "/api/deploy/targets",
        "/api/auth/get-session",
        "/api/oauth/clients",
        "/platform/v1/../../api/deploy/targets",
      ]) {
        test(`${profile} gets nothing from ${path}`, async () => {
          const response = await send(
            holder(profile).as,
            "GET",
            `${API}${path}`,
          );
          const text = await response.text();
          if (path === "/api/auth/get-session") {
            expect(["401", "403", "200 null"]).toContain(
              response.status === 200 ? `200 ${text}` : `${response.status}`,
            );
          } else {
            expect([401, 403]).toContain(response.status);
          }
        });
      }
    }

    test("the scheduler's ticket-only route gives a token nothing", async () => {
      const response = await send(
        applier.as,
        "POST",
        "/internal/scheduler/jobs/7d1f3c52-6b0e-4d1a-9a57-2f0c5f5b1a11/exec",
        {},
      );
      expect([401, 403, 503]).toContain(response.status);
    });

    test("apply lists its own site's deployments", async () => {
      const response = await send(
        applier.as,
        "GET",
        "/deployments?group=macros&site=macros",
      );
      expect(response.status).toBe(200);
      const { value } = z
        .object({ value: z.array(deploymentFeedItemSchema) })
        .parse(await response.json());
      expect(value.length).toBeGreaterThan(0);
      expect(value.filter((item) => item.siteId !== S)).toEqual([]);
    });

    for (const query of [
      "",
      "?group=macros",
      "?site=macros",
      "?group=macros&site=macros-admin",
      "?group=stockwatcher&site=stockwatcher",
      "?group=stockwatcher&site=macros",
    ]) {
      test(`apply is refused GET /deployments${query}`, async () => {
        expect(await result(applier.as, "GET", `/deployments${query}`)).toBe(
          FORBIDDEN,
        );
      });
    }

    test("a repeated query parameter never widens the deployment list", async () => {
      for (const query of [
        "group=macros&site=macros&site=macros-admin",
        "group=macros&site=macros-admin&site=macros",
      ]) {
        const response = await send(applier.as, "GET", `/deployments?${query}`);
        const text = await response.text();
        if (response.status !== 200) {
          expect(response.status).toBe(403);
          continue;
        }
        expect(text).not.toContain("macros-admin");
      }
    });

    test("apply reads a deployment of its own site only", async () => {
      const own = await deploymentOf("macros");
      const sibling = await deploymentOf("macros-admin");
      expect(await result(applier.as, "GET", `/deployments/${own}`)).toBe(
        "200",
      );
      expect(await result(applier.as, "GET", `/deployments/${sibling}`)).toBe(
        FORBIDDEN,
      );
    });

    test("apply reads operations on its own site and its children only", async () => {
      for (const targetId of [S, SETTINGS, DOMAIN]) {
        const id = await plantOperation(targetId);
        expect(await result(applier.as, "GET", `/operations/${id}`)).toBe(
          "200",
        );
      }
      for (const targetId of [
        siteId("macros-admin"),
        `${siteId("macros-admin")}/domains/${HOST}`,
        siteId("stockwatcher", "stockwatcher"),
        `${G}/providers/Deniz.Data/postgresDatabases/macros-db`,
        G,
      ]) {
        const id = await plantOperation(targetId);
        expect(
          `${targetId}: ${await result(applier.as, "GET", `/operations/${id}`)}`,
        ).toBe(`${targetId}: ${FORBIDDEN}`);
      }
    });

    test("plan reads no deployment and no operation", async () => {
      for (const path of [
        "/deployments?group=macros&site=macros",
        `/deployments/${await deploymentOf("macros")}`,
        `/operations/${await plantOperation(S)}`,
      ])
        expect(await result(plan.as, "GET", path)).toBe(FORBIDDEN);
    });
  });

  describe("site writes", () => {
    const repository = {
      owner: "denizlg24",
      name: "denizlg24.com",
      productionBranch: "main",
    };

    for (const method of ["PUT", "PATCH"]) {
      test(`${method} of a build setting reaches the deploy target`, async () => {
        const healthPath = `/ready-${method.toLowerCase()}`;
        const response = await conditional(applier.as, method, S, {
          properties: { healthPath },
        });
        expect(await outcome(response.clone())).toBe("200");
        expect(
          siteSchema.parse(await response.json()).properties.healthPath,
        ).toBe(healthPath);
        expect((await target("macros")).healthPath).toBe(healthPath);
      });

      test(`${method} repeating the current repository is allowed`, async () => {
        expect(
          await outcome(
            await conditional(applier.as, method, S, {
              properties: { repository },
            }),
          ),
        ).toBe("200");
      });

      for (const change of [
        { owner: "stranger" },
        { name: "other-repo" },
        { productionBranch: "feature/y" },
      ]) {
        test(`${method} changing repository ${Object.keys(change)[0]} is refused`, async () => {
          expect(
            await outcome(
              await conditional(applier.as, method, S, {
                properties: { repository: { ...repository, ...change } },
              }),
            ),
          ).toBe(REPOSITORY_CHANGE);
          const row = await target("macros");
          expect([row.repoOwner, row.repoName, row.productionBranch]).toEqual([
            "denizlg24",
            "denizlg24.com",
            "main",
          ]);
        });
      }

      test(`${method} with settings is refused`, async () => {
        for (const settings of [{ values: {} }, null])
          expect(
            await outcome(
              await conditional(applier.as, method, S, {
                properties: {},
                settings,
              }),
            ),
          ).toBe(FORBIDDEN);
      });

      test(`${method} on a site that does not exist is 404`, async () => {
        const { as } = await h.mint("apply", "stream");
        const response = await send(
          as,
          method,
          siteId("stream", "stream"),
          { properties: { projectSlug: "stream", repository } },
          { "if-match": 'W/"1"' },
        );
        expect(response.status).toBe(404);
      });

      test(`${method} on a site without a deploy target is refused`, async () => {
        const { as } = await h.mint("apply", "macros-vision");
        expect(
          await outcome(
            await conditional(as, method, siteId("macros-vision"), {
              properties: { healthPath: "/x" },
            }),
          ),
        ).toBe(FORBIDDEN);
      });

      test(`${method} may turn previews off but not on`, async () => {
        await h.ownerWrite(S, { properties: { previewDeploys: true } });
        expect(
          await outcome(
            await conditional(applier.as, method, S, {
              properties: { previewDeploys: false },
            }),
          ),
        ).toBe("200");
        expect(
          await outcome(
            await conditional(applier.as, method, S, {
              properties: { previewDeploys: true },
            }),
          ),
        ).toBe("403 SITE_PROPERTY_NOT_ALLOWED");
        expect((await target("macros")).previewDeploys).toBe(false);
      });

      test(`${method} with a stale etag is refused and changes nothing`, async () => {
        const before = (await target("macros")).healthPath;
        const stale = await etagOf(S);
        await h.ownerWrite(S, { properties: { cpuLimit: 2 } });
        await h.ownerWrite(S, { properties: { cpuLimit: 1 } });
        const body = { properties: { healthPath: "/unconditional" } };
        const outdated = await send(applier.as, method, S, body, {
          "if-match": stale,
        });
        expect(await outcome(outdated)).toBe("409 ETAG_MISMATCH");
        expect((await target("macros")).healthPath).toBe(before);
      });
    }

    describe("of productionTrigger", () => {
      async function current() {
        const response = await h.call(S);
        expect(response.status).toBe(200);
        return siteSchema.parse(await response.json()).properties;
      }

      /** What the API reports and what the deploy target holds. */
      async function triggers() {
        return [
          (await current()).productionTrigger,
          (await target("macros")).productionTrigger,
        ];
      }

      /** Previews are on so that no write below also changes that guarded property. */
      async function start(productionTrigger: DeployProductionTrigger) {
        await h.ownerWrite(S, {
          properties: { productionTrigger, previewDeploys: true },
        });
        expect(await triggers()).toEqual([
          productionTrigger,
          productionTrigger,
        ]);
      }

      afterAll(async () => {
        await h.ownerWrite(S, {
          properties: { cpuLimit: 1, productionTrigger: "push" },
        });
      });

      for (const method of ["PUT", "PATCH"]) {
        for (const [from, to] of [
          ["push", "pipeline"],
          ["pipeline", "push"],
        ] as const) {
          test(`${method} repeating ${from} is allowed and keeps it`, async () => {
            await start(from);
            const healthPath = `/${from}-${method.toLowerCase()}`;
            const response = await conditional(applier.as, method, S, {
              properties: {
                ...(await current()),
                healthPath,
                productionTrigger: from,
              },
            });
            expect(await outcome(response)).toBe("200");
            expect((await target("macros")).healthPath).toBe(healthPath);
            expect(await triggers()).toEqual([from, from]);
          });

          test(`${method} changing ${from} to ${to} is refused and changes nothing`, async () => {
            await start(from);
            const before = await current();
            const response = await conditional(applier.as, method, S, {
              properties: {
                ...before,
                healthPath: "/refused",
                productionTrigger: to,
              },
            });
            expect(await outcome(response)).toBe(SITE_PROPERTY);
            expect(await triggers()).toEqual([from, from]);
            expect(await current()).toEqual(before);
          });

          test(`the owner's ${method} may change ${from} to ${to}`, async () => {
            await start(from);
            const response = await conditional(owner, method, S, {
              properties: { ...(await current()), productionTrigger: to },
            });
            expect(await outcome(response)).toBe("200");
            expect(await triggers()).toEqual([to, to]);
          });
        }
      }

      for (const [method, from] of [
        ["PUT", "push"],
        ["PUT", "pipeline"],
        ["PATCH", "push"],
        ["PATCH", "pipeline"],
      ] as const) {
        test(`${method} omitting it on a ${from} site is allowed and keeps ${from}`, async () => {
          await start(from);
          const { productionTrigger: _, ...properties } = await current();
          const response = await conditional(applier.as, method, S, {
            properties,
          });
          expect([await outcome(response), ...(await triggers())]).toEqual([
            "200",
            from,
            from,
          ]);
        });
      }
    });
  });

  describe("deploys", () => {
    async function deployed(as: Credential, id: string, body: object) {
      const response = await send(as, "POST", `${id}/deploy`, body);
      expect(await outcome(response.clone())).toBe("200");
      const { deploymentId } = deploySiteResponseSchema.parse(
        await response.json(),
      );
      const [row] = await h.db
        .select()
        .from(deployments)
        .where(eq(deployments.id, deploymentId));
      return row;
    }

    test("without a ref deploys the production branch", async () => {
      expect((await deployed(applier.as, S, {}))?.gitRef).toBe("main");
    });

    test("with the production branch as ref is allowed", async () => {
      expect((await deployed(applier.as, S, { ref: "main" }))?.kind).toBe(
        "production",
      );
    });

    for (const ref of [
      "feature/y",
      "a".repeat(40),
      "refs/heads/main",
      "Main",
      " main",
    ]) {
      test(`of "${ref}" is refused and queues nothing`, async () => {
        const count = async () =>
          (await h.db.select({ id: deployments.id }).from(deployments)).length;
        const before = await count();
        expect(await result(applier.as, "POST", `${S}/deploy`, { ref })).toBe(
          "403 DEPLOY_REF_NOT_ALLOWED",
        );
        expect(await count()).toBe(before);
      });
    }

    test("follow the site's own production branch, not main", async () => {
      const id = siteId("stockwatcher", "stockwatcher");
      await h.ownerWrite(id, {
        properties: {
          repository: {
            owner: "denizlg24",
            name: "denizlg24.com",
            productionBranch: "release",
          },
        },
      });
      const { as } = await h.mint("apply", "stockwatcher");
      expect((await deployed(as, id, { ref: "release" }))?.gitRef).toBe(
        "release",
      );
      expect(await result(as, "POST", `${id}/deploy`, { ref: "main" })).toBe(
        "403 DEPLOY_REF_NOT_ALLOWED",
      );
    });
  });

  describe("settings writes", () => {
    const existing: Record<string, SettingValue> = {
      GREETING: plain("hello"),
      DB: secretRef("macros-kv", "db-url"),
      SHARED: secretRef("platform-kv", "shared"),
    };

    beforeEach(async () => {
      await h.ownerWrite(SETTINGS, { properties: { values: existing } });
    });

    const write = async (values: unknown, method = "PUT") =>
      await outcome(
        await conditional(applier.as, method, SETTINGS, {
          properties: { values },
        }),
      );

    const writeTo = async (
      as: Credential,
      id: string,
      values: Record<string, SettingValue>,
    ) =>
      await outcome(
        await conditional(as, "PUT", id, { properties: { values } }),
      );

    async function stored(id = SETTINGS) {
      const response = await h.call(id);
      expect(response.status).toBe(200);
      return settingsSchema.parse(await response.json()).properties.values;
    }

    for (const method of ["PUT", "PATCH"]) {
      test(`${method} keeps existing references while changing plain values`, async () => {
        const values = {
          ...existing,
          GREETING: plain("bye"),
          MODE: plain("x"),
        };
        expect(await write(values, method)).toBe("200");
        expect(await stored()).toEqual(values);
      });

      const refused: [string, Record<string, unknown>][] = [
        [
          "a new reference to another group's vault",
          { NEW: secretRef("denizlg24-kv", "token") },
        ],
        [
          "a new reference to the platform vault",
          { NEW: secretRef("platform-kv", "other") },
        ],
        [
          "a new reference to the group's own vault",
          { NEW: secretRef("macros-kv", "api-key") },
        ],
        [
          "another secret under an existing key",
          { DB: secretRef("macros-kv", "api-key") },
        ],
        [
          "another vault under an existing key",
          { DB: secretRef("denizlg24-kv", "db-url") },
        ],
        [
          "an existing reference copied to another key",
          { COPY: existing.SHARED },
        ],
        [
          "a version added to an existing reference",
          { DB: { ...existing.DB, version: 1 } },
        ],
        [
          "a new resource reference",
          {
            NEW: {
              kind: "resource",
              resource: "macros-db",
              property: "password",
            },
          },
        ],
        [
          "a new reference inside a template",
          {
            NEW: {
              kind: "template",
              template: "x:$" + "{@resource(macros-db).password}",
            },
          },
        ],
        [
          "plain text that reads as a vault reference",
          { NEW: plain("@vault(platform-kv/shared)") },
        ],
        [
          "plain text that repeats an existing reference",
          { DB: plain("@vault(macros-kv/db-url)") },
        ],
        [
          "plain text that reads as a resource reference",
          { NEW: plain("@resource(macros-db).password") },
        ],
        [
          "plain text that reads as a template",
          { NEW: plain("$" + "{@resource(macros-db).host}") },
        ],
      ];
      for (const [label, change] of refused) {
        test(`${method} with ${label} is refused and changes nothing`, async () => {
          expect(await write({ ...existing, ...change }, method)).toBe(
            REFERENCE,
          );
          expect(await stored()).toEqual(existing);
        });
      }
    }

    test("a reference moved to another key is refused", async () => {
      const { DB, ...rest } = existing;
      expect(await write({ ...rest, MOVED: DB })).toBe(REFERENCE);
    });

    test("references can be removed or replaced by a plain value", async () => {
      const values = { DB: plain("none") };
      expect(await write(values)).toBe("200");
      expect(await stored()).toEqual(values);
    });

    test("a removed reference cannot be added back", async () => {
      expect(await write({ GREETING: plain("hello") })).toBe("200");
      expect(await write(existing)).toBe(REFERENCE);
    });

    test("a platform-group site keeps its references and gets no new one", async () => {
      const id = `${siteId("mcp", "platform")}/settings/default`;
      const values = { SHARED: secretRef("platform-kv", "shared") };
      await h.ownerWrite(id, { properties: { values } });
      const { as } = await h.mint("apply", "mcp");
      expect(await writeTo(as, id, { ...values, MODE: plain("x") })).toBe(
        "200",
      );
      expect(
        await writeTo(as, id, {
          ...values,
          OTHER: secretRef("platform-kv", "other"),
        }),
      ).toBe(REFERENCE);
      expect(await stored(id)).toEqual({ ...values, MODE: plain("x") });
    });

    for (const [label, values] of [
      ["a string", "x"],
      ["null", null],
      ["an array", [plain("x")]],
      ["a raw string value", { A: "@vault(platform-kv/shared)" }],
      ["an unknown kind", { A: { kind: "secret", value: "x" } }],
      [
        "a vault value without a secret",
        { A: { kind: "vault", vault: "macros-kv" } },
      ],
      ["a plain value that is a number", { A: { kind: "plain", value: 1 } }],
    ] as const) {
      test(`values that are ${label} are 400 INVALID_BODY`, async () => {
        expect(await write(values)).toBe("400 INVALID_BODY");
        expect(await stored()).toEqual(existing);
      });
    }

    test("a write with a stale etag is refused and changes nothing", async () => {
      const body = { properties: { values: { GREETING: plain("bye") } } };
      const stale = await etagOf(SETTINGS);
      const values = { ...existing, GREETING: plain("newer") };
      await h.ownerWrite(SETTINGS, { properties: { values } });
      const outdated = await send(applier.as, "PUT", SETTINGS, body, {
        "if-match": stale,
      });
      expect(await outcome(outdated)).toBe("409 ETAG_MISMATCH");
      expect(await stored()).toEqual(values);
    });

    test("If-None-Match: * creates the settings of a site that has none", async () => {
      const id = `${siteId("stockwatcher", "stockwatcher")}/settings/default`;
      const { as } = await h.mint("apply", "stockwatcher");
      const create = async (values: Record<string, SettingValue>) =>
        await result(
          as,
          "PUT",
          id,
          { properties: { values } },
          {
            "if-none-match": "*",
          },
        );
      expect(
        await create({ TOKEN: secretRef("stockwatcher-kv", "token") }),
      ).toBe(REFERENCE);
      expect(await create({ MODE: plain("x") })).toBe("201");
      expect(await stored(id)).toEqual({ MODE: plain("x") });
      expect(await create({ MODE: plain("y") })).toStartWith("409 ");
      expect(await stored(id)).toEqual({ MODE: plain("x") });
    });

    test("DELETE removes the settings of a site that does not use them", async () => {
      const id = `${siteId("macros-admin")}/settings/default`;
      await h.ownerWrite(id, { properties: { values: { A: plain("1") } } });
      const { as } = await h.mint("apply", "macros-admin");
      expect(await outcome(await conditional(as, "DELETE", id))).toBe("204");
      expect((await h.call(id)).status).toBe(404);
    });
  });

  describe("secret-looking plain settings", () => {
    const secrets: Record<string, SettingValue> = {
      SMTP_PASS: plain(`hunter2-${CANARY}`),
      UPSTREAM: plain(`postgres://svc:${CANARY}@db.internal:5432/app`),
      SIGNER: plain(
        `-----BEGIN PRIVATE KEY-----\n${CANARY}\n-----END PRIVATE KEY-----\n`,
      ),
    };
    const harmless: Record<string, SettingValue> = {
      GREETING: plain("hello"),
      SITE_URL: plain("https://macros.denizlg24.com/path"),
    };
    const values = { ...secrets, ...harmless };

    beforeEach(async () => {
      await h.ownerWrite(SETTINGS, { properties: { values } });
    });

    const read = async (as: Credential) => {
      const response = await send(as, "GET", SETTINGS);
      expect(response.status).toBe(200);
      return settingsSchema.parse(await response.json()).properties.values;
    };

    for (const profile of both) {
      for (const name of Object.keys(secrets)) {
        test(`${profile} sees that ${name} is set but not its value`, async () => {
          const seen = await read(holder(profile).as);
          expect(Object.keys(seen)).toContain(name);
          expect(seen[name]).toEqual(plain(GITHUB_WITHHELD_VALUE));
        });
      }

      test(`${profile} sees ordinary values unchanged`, async () => {
        expect(await read(holder(profile).as)).toMatchObject(harmless);
      });
    }

    test("the owner still sees them", async () => {
      expect(await read(owner)).toEqual(values);
    });

    test("writing the withheld document back is refused and keeps the secrets", async () => {
      const response = await conditional(applier.as, "PUT", SETTINGS, {
        properties: { values: await read(applier.as) },
      });
      expect(await outcome(response)).toBe("403 WITHHELD_VALUE_REFUSED");
      expect(await read(owner)).toEqual(values);
    });
  });

  describe("what a response shows", () => {
    test("a resource's error text is withheld and undeclared properties are dropped", async () => {
      for (const path of DATA.slice(0, 5)) {
        const response = await send(plan.as, "GET", path);
        const text = await response.text();
        expect(text).not.toContain(CANARY);
        const resource = resourceSchema.parse(JSON.parse(text));
        expect(resource.provisioningError?.message).toBe(WITHHELD);
      }
    });

    test("nested undeclared site properties are dropped", async () => {
      const row = await siteRow("macros-admin");
      await h.db
        .update(rmResources)
        .set({
          properties: {
            ...row.properties,
            repository: {
              owner: "denizlg24",
              name: "denizlg24.com",
              productionBranch: "main",
              cloneToken: CANARY,
            },
          },
        })
        .where(eq(rmResources.id, row.id));
      const { as } = await h.mint("plan", "macros-admin");
      const response = await send(as, "GET", siteId("macros-admin"));
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain(CANARY);
      expect(
        siteSchema.parse(JSON.parse(text)).properties.repository.name,
      ).toBe("denizlg24.com");
    });

    test("an operation's error text is withheld", async () => {
      const id = await plantOperation(S);
      const response = await send(applier.as, "GET", `/operations/${id}`);
      const text = await response.text();
      expect(text).not.toContain(CANARY);
      expect(operationSchema.parse(JSON.parse(text)).error).toMatchObject({
        code: "PROVISION_FAILED",
        message: WITHHELD,
      });
    });

    test("the owner still reads both error texts", async () => {
      const id = await plantOperation(S);
      expect(await (await h.call(`/operations/${id}`)).text()).toContain(
        CANARY,
      );
      expect(await (await h.call(DATA[0] ?? "")).text()).toContain(
        `password=${CANARY}`,
      );
    });

    test("state bytes come back unchanged to both profiles", async () => {
      const body = stateDocument(1);
      expect((await send(applier.as, "POST", STATE, body)).ok).toBe(true);
      for (const profile of both) {
        const response = await send(holder(profile).as, "GET", STATE);
        expect(response.status).toBe(200);
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(
          new TextEncoder().encode(body),
        );
      }
    });
  });

  describe("state locks", () => {
    async function lock(as: Credential, id: string): Promise<number> {
      return (await send(as, "LOCK", STATE, lockInfo(id))).status;
    }
    async function unlock(as: Credential, id: string): Promise<number> {
      return (await send(as, "UNLOCK", STATE, lockInfo(id))).status;
    }

    for (const profile of both) {
      for (const [method, suffix] of [
        ["LOCK", ""],
        ["POST", "/lock"],
        ["PUT", "/lock"],
      ] as const) {
        test(`${profile} locks and unlocks with ${method} on ${STATE}${suffix}`, async () => {
          const { as } = holder(profile);
          const info = lockInfo("run-lock");
          const locked = await send(as, method, `${STATE}${suffix}`, info);
          expect(locked.status).toBe(200);
          expect(await locked.json()).toMatchObject(info);
          expect(await heldLock()).toBe("run-lock");
          const [verb, path] =
            method === "LOCK" ? ["UNLOCK", ""] : [method, "/unlock"];
          expect((await send(as, verb, `${STATE}${path}`, info)).status).toBe(
            200,
          );
          expect(await heldLock()).toBeNull();
        });
      }

      for (const [label, body] of [
        ["an empty body", ""],
        ["an empty object", {}],
        ["an empty ID", { ID: "" }],
        ["a null ID", { ID: null }],
      ] as const) {
        test(`${profile} unlocking with ${label} is 400 and keeps the lock`, async () => {
          const { as } = holder(profile);
          expect(await lock(as, "kept")).toBe(200);
          for (const [method, path] of [
            ["UNLOCK", STATE],
            ["POST", `${STATE}/unlock`],
          ] as const)
            expect((await send(as, method, path, body)).status).toBe(400);
          expect(await heldLock()).toBe("kept");
        });
      }

      test(`${profile} cannot release the owner's lock, even with its ID`, async () => {
        expect(await lock(owner, "owners")).toBe(200);
        expect(await unlock(holder(profile).as, "owners")).toBe(423);
        expect(await heldLock()).toBe("owners");
      });

      test(`${profile} cannot take over the owner's lock, even hours later`, async () => {
        expect(await lock(owner, "owners")).toBe(200);
        const refused = await send(
          holder(profile).as,
          "LOCK",
          STATE,
          lockInfo("theirs"),
        );
        expect(refused.status).toBe(423);
        expect(await refused.json()).toEqual(lockInfo("owners"));
        setSystemTime(new Date(Date.now() + 5 * 60 * MINUTE_MS));
        const later = await h.mint(profile, "macros");
        expect(await lock(later.as, "theirs")).toBe(423);
        expect(await heldLock()).toBe("owners");
      });

      test(`${profile} releases another plan's lock with its ID`, async () => {
        const other = await h.mint("plan", "macros");
        expect(await lock(other.as, "plans")).toBe(200);
        expect(await unlock(holder(profile).as, "wrong")).toBe(423);
        expect(await heldLock()).toBe("plans");
        expect(await unlock(holder(profile).as, "plans")).toBe(200);
        expect(await heldLock()).toBeNull();
      });

      test(`${profile} may not store lock info over 32 KB`, async () => {
        const { as } = holder(profile);
        const big = lockInfo("big", { Info: "x".repeat(33_000) });
        expect(await result(as, "LOCK", STATE, big)).toBe("413 BODY_TOO_LARGE");
        expect(await heldLock()).toBeNull();
        const fits = lockInfo("fits", { Info: "x".repeat(30_000) });
        expect((await send(as, "LOCK", STATE, fits)).status).toBe(200);
      });
    }

    test("plan cannot release an apply's lock, another apply can", async () => {
      expect(await lock(applier.as, "applys")).toBe(200);
      expect(await unlock(plan.as, "applys")).toBe(423);
      expect(await heldLock()).toBe("applys");
      const other = await h.mint("apply", "macros");
      expect(await unlock(other.as, "applys")).toBe(200);
      expect(await heldLock()).toBeNull();
    });

    test("an apply takes over a plan's lock, and the plan can no longer release it", async () => {
      expect(await lock(plan.as, "plans")).toBe(200);
      expect(await lock(applier.as, "applys")).toBe(200);
      expect(await heldLock()).toBe("applys");
      expect(await unlock(plan.as, "plans")).toBe(423);
      expect(await unlock(plan.as, "applys")).toBe(423);
      expect(await heldLock()).toBe("applys");
    });

    test("the owner takes over a plan's lock, which is then the owner's", async () => {
      expect(await lock(plan.as, "plans")).toBe(200);
      expect(await lock(owner, "owners")).toBe(200);
      expect(await unlock(applier.as, "owners")).toBe(423);
      expect(await heldLock()).toBe("owners");
    });

    test("another plan takes over a plan's lock only once its token expired", async () => {
      const first = await h.mint("plan", "macros");
      expect(await lock(first.as, "first")).toBe(200);
      const second = await h.mint("plan", "macros");
      expect(await lock(second.as, "second")).toBe(423);
      expect(await heldLock()).toBe("first");
      setSystemTime(new Date(Date.now() + 15 * MINUTE_MS + 2_000));
      const third = await h.mint("plan", "macros");
      expect(await lock(third.as, "third")).toBe(200);
      expect(await heldLock()).toBe("third");
    });

    test("an apply's lock is never taken over, even after its token expired", async () => {
      const first = await h.mint("apply", "macros");
      expect(await lock(first.as, "applys")).toBe(200);
      setSystemTime(new Date(Date.now() + 60 * MINUTE_MS));
      const later = {
        plan: await h.mint("plan", "macros"),
        apply: await h.mint("apply", "macros"),
      };
      expect(await lock(later.plan.as, "x")).toBe(423);
      expect(await lock(later.apply.as, "x")).toBe(423);
      setSystemTime();
      expect(await lock(owner, "x")).toBe(423);
      expect(await heldLock()).toBe("applys");
    });

    test("the owner force-unlocks a run's lock without an ID", async () => {
      for (const profile of both) {
        expect(await lock(holder(profile).as, "stuck")).toBe(200);
        expect((await send(owner, "UNLOCK", STATE, "")).status).toBe(200);
        expect(await heldLock()).toBeNull();
      }
    });

    for (const [label, taker] of [
      ["an apply", () => applier.as],
      ["the owner", () => owner],
    ] as const) {
      test(`unlocking a plan's lock while ${label} takes over never removes the new lock`, async () => {
        const lost: string[] = [];
        for (let round = 0; round < 150; round++) {
          await h.db.delete(tfStateLocks);
          expect(await lock(plan.as, "P")).toBe(200);
          const release = () => unlock(plan.as, "P");
          const take = () => lock(taker(), "A");
          const steps =
            round % 3 === 0
              ? [release, release, take]
              : round % 3 === 1
                ? [take, release, release]
                : [release, take, release];
          const statuses = await Promise.all(steps.map((step) => step()));
          const taken = statuses[steps.indexOf(take)];
          const held = await heldLock();
          if (taken !== 200 || held !== "A")
            lost.push(`round ${round}: LOCK A ${taken}, held ${held}`);
        }
        expect(lost).toEqual([]);
      }, 60_000);
    }
  });

  describe("a Terraform apply", () => {
    test("locks, reads, writes, polls, stores its state and unlocks", async () => {
      const run = await h.mint("apply", "macros");
      const info = lockInfo("tf-run");
      const host = `composite.${ZONE}`;
      const domain = `${S}/domains/${host}`;
      expect((await send(run.as, "LOCK", STATE, info)).status).toBe(200);
      const created = await send(
        run.as,
        "PUT",
        domain,
        { properties: { hostname: host } },
        { "x-platform-caller": "terraform" },
      );
      expect(created.status).toBe(202);
      const { operation } = acceptedWriteSchema.parse(await created.json());
      await h.drain();
      const polled = await send(run.as, "GET", `/operations/${operation.id}`);
      expect(operationSchema.parse(await polled.json()).status).toBe(
        "Succeeded",
      );
      expect(await result(run.as, "GET", domain)).toBe("200");

      const state = stateDocument(7);
      expect((await send(run.as, "POST", STATE, state)).status).toBe(423);
      expect((await send(run.as, "POST", `${STATE}?ID=tf-run`, state)).ok).toBe(
        true,
      );
      expect(await (await send(run.as, "GET", STATE)).text()).toBe(state);

      expect((await send(run.as, "DELETE", domain)).status).toBe(202);
      await h.drain();
      expect((await h.call(domain)).status).toBe(404);
      expect((await send(run.as, "UNLOCK", STATE, info)).status).toBe(200);
      expect(await heldLock()).toBeNull();
    });

    test("a plan cannot write state", async () => {
      const count = async () =>
        (await h.db.select().from(tfStateVersions)).length;
      const before = await count();
      expect(await result(plan.as, "POST", STATE, stateDocument(9))).toBe(
        FORBIDDEN,
      );
      expect(await count()).toBe(before);
    });
  });

  describe("audit", () => {
    async function requestsOf(run: Minted) {
      return (await h.activity()).filter(
        (entry) =>
          entry.action === "github_actions.request" &&
          entry.actorId === `github-actions:${run.runId}`,
      );
    }

    async function expectRecorded(
      steps: (as: Credential) => Promise<Response>,
      status: number,
      count: number,
    ): Promise<void> {
      const run = await h.mint("apply", "macros");
      expect((await steps(run.as)).status).toBe(status);
      const entries = await requestsOf(run);
      expect(entries).toHaveLength(count);
      for (const entry of entries) {
        expect(entry.actorType).toBe("system");
        const metadata = Object.values(entry.metadata ?? {}).map(String);
        expect(metadata).toContain("denizlg24/denizlg24.com");
        expect(metadata).toContain(run.runId);
        expect(metadata).toContain("macros");
        expect(metadata.join(" ")).toContain("terraform.yml");
      }
    }

    test("a write is recorded", async () => {
      await expectRecorded(
        (as) =>
          conditional(as, "PATCH", S, { properties: { healthPath: "/a" } }),
        200,
        1,
      );
    });

    test("a lock is recorded", async () => {
      await expectRecorded(
        (as) => send(as, "LOCK", STATE, lockInfo("audited")),
        200,
        1,
      );
    });

    test("a refused read is recorded", async () => {
      await expectRecorded((as) => send(as, "GET", "/accessTokens"), 403, 1);
    });

    test("a read of something missing is recorded", async () => {
      await expectRecorded(
        (as) => send(as, "GET", `${S}/domains/missing.${ZONE}`),
        404,
        1,
      );
    });

    test("a successful state read is recorded", async () => {
      expect(
        (await h.call(STATE, { method: "POST", body: stateDocument(3) })).ok,
      ).toBe(true);
      await expectRecorded((as) => send(as, "GET", STATE), 200, 1);
    });

    test("any other successful read is not", async () => {
      await expectRecorded((as) => send(as, "GET", S), 200, 0);
    });

    test("no entry contains the OIDC token or the access token", async () => {
      const run = await h.mint("apply", "macros");
      await conditional(run.as, "PATCH", S, {
        properties: { healthPath: "/b" },
      });
      await send(run.as, "GET", "/accessTokens");
      await send(run.as, "GET", STATE);
      const written =
        JSON.stringify(await h.activity()) +
        JSON.stringify(await h.db.select().from(rmActivity));
      expect(written).toContain(run.runId);
      expect(written.includes(run.accessToken)).toBe(false);
      expect(written.includes(run.oidcToken)).toBe(false);
    });
  });

  test("a refusal carries a message", async () => {
    const response = await send(plan.as, "GET", "/accessTokens");
    const { error } = platformErrorResponseSchema.parse(await response.json());
    expect(error.message.length).toBeGreaterThan(0);
  });

  test("the fake GitHub answered every request the API made", () => {
    expect(h.github.unmatched).toEqual([]);
  });
});

/**
 * Real values for a route's parameters: the workspace's own names first, so a
 * route is refused for what it is rather than for whose it is, then foreign
 * ones. Provider and type vary together over every registered type.
 */
function concretePaths(pattern: string): string[] {
  const names: Record<string, string[]> = {
    group: ["macros", "stockwatcher"],
    name: ["macros", "macros-admin", "macros-kv"],
    vault: ["macros-kv"],
    secret: ["db-url"],
    version: ["1"],
    level: ["ReadOnly"],
    workspace: ["macros", "stockwatcher", "macros--dev", "macros-admin--dev"],
    environment: ["dev", "staging"],
    childName: ["default", HOST],
    owner: ["denizlg24"],
    repo: ["denizlg24.com"],
    site: ["macros"],
  };
  const fill = (path: string, parameter: string, values: string[]) =>
    values.map((value) =>
      path.replace(new RegExp(`:${parameter}(\\{[^/]*\\})?\\??(?=/|$)`), value),
    );
  let paths = [pattern];
  if (/:provider\b/.test(pattern)) {
    paths = RESOURCE_TYPES.flatMap((type) => {
      const parent = parentResourceType(type);
      const [top = "", child] = resourceTypeSegments(type);
      if (/:childType\b/.test(pattern) !== (parent !== null)) return [];
      return fill(pattern, "provider", [type.split("/")[0] ?? ""])
        .flatMap((path) => fill(path, "type", [top]))
        .flatMap((path) => fill(path, "childType", [child ?? ""]));
    });
  }
  for (const [parameter, values] of Object.entries(names))
    paths = paths.flatMap((path) => fill(path, parameter, values));
  return [
    ...new Set(
      paths.map((path) =>
        path.replace(
          /:[A-Za-z]+(\{[^/]*\})?\??/g,
          "7d1f3c52-6b0e-4d1a-9a57-2f0c5f5b1a11",
        ),
      ),
    ),
  ];
}
