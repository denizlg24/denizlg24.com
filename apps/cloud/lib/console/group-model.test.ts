import { describe, expect, test } from "bun:test";

import type { Resource } from "@repo/schemas/platform";

import {
  buildGroupModel,
  GHOST_BLOCK,
  type GroupModel,
  type GroupRow,
} from "./group-model";
import {
  bucket,
  DAY,
  endpoint,
  idOf,
  iso,
  NOW,
  postgres,
  reference,
  secret,
  site,
  slot,
  vault,
} from "./test-fixtures";

const GROUP = "shortn-prod";

const web = site(GROUP, "web");
const api = site(GROUP, "api");
const zetaDb = postgres(GROUP, "zeta-db");
const files = bucket(GROUP, "files");
const kv = vault(GROUP, "kv");
const kvTwo = vault(GROUP, "kv-two");
const stripeHook = endpoint(GROUP, "stripe-hook");

const resources: Resource[] = [zetaDb, web, kvTwo, stripeHook, files, kv, api];

const webProduction = slot(GROUP, "web", "production");
const webStaging = slot(GROUP, "web", "staging");
const apiProduction = slot(GROUP, "api", "production");
const slots: Resource[] = [webStaging, apiProduction, webProduction];

const jwt = secret(GROUP, "kv", "jwt", { expiresAt: iso(NOW + 3 * DAY) });
const dbPass = secret(GROUP, "kv", "db-pass");
const old = secret(GROUP, "kv", "old", { expiresAt: iso(NOW - 2 * DAY) });
const off = secret(GROUP, "kv", "off", {
  enabled: false,
  expiresAt: iso(NOW - DAY),
});
const far = secret(GROUP, "kv", "far", { expiresAt: iso(NOW + 400 * DAY) });
const other = secret(GROUP, "kv-two", "other");
const secrets: Resource[] = [jwt, dbPass, old, off, far, other];

const CORE_ID = idOf("shared-data", "Deniz.Data/postgresDatabases", ["core"]);
const MACROS_WEB_ID = idOf("macros-prod", "Deniz.Web/sites", ["macros-web"]);
const MACROS_SECRET_ID = idOf("macros-prod", "Deniz.KeyVault/vaults/secrets", [
  "macros-kv",
  "key",
]);
const MACROS_VAULT_ID = idOf("macros-prod", "Deniz.KeyVault/vaults", [
  "macros-kv",
]);

const references = [
  reference(api.id, jwt.id),
  reference(api.id, dbPass.id),
  reference(api.id, zetaDb.id),
  reference(webStaging.id, zetaDb.id),
  reference(web.id, zetaDb.id),
  reference(web.id, webProduction.id),
  reference(api.id, CORE_ID),
  reference(MACROS_WEB_ID, jwt.id),
  reference(stripeHook.id, dbPass.id),
  reference(web.id, files.id),
];

function model(): GroupModel {
  return buildGroupModel({
    group: GROUP,
    resources,
    slots,
    secrets,
    references,
    now: NOW,
  });
}

function rowFor(built: GroupModel, id: string): GroupRow | undefined {
  return built.sections
    .flatMap((section) => section.rows)
    .find((row) => row.resource.id === id);
}

function edgeKeys(built: GroupModel): string[] {
  return built.edges.map((e) => `${e.from} -> ${e.to}`).sort();
}

describe("buildGroupModel sections", () => {
  test("sections come in the fixed kind order and omit empty kinds", () => {
    expect(model().sections.map((section) => section.kind)).toEqual([
      "sites",
      "data",
      "storage",
      "vault",
      "external",
    ]);
  });

  test("rows inside a section are sorted by name", () => {
    const built = model();
    const names = (kind: string) =>
      built.sections
        .find((section) => section.kind === kind)
        ?.rows.map((row) => row.resource.name);
    expect(names("sites")).toEqual(["api", "web"]);
    expect(names("vault")).toEqual(["kv", "kv-two"]);
  });

  test("a group with no resources has no sections", () => {
    const built = buildGroupModel({
      group: GROUP,
      resources: [],
      slots: [],
      secrets: [],
      references: [],
      now: NOW,
    });
    expect(built.sections).toEqual([]);
  });

  test("sections do not depend on the input order", () => {
    const reversed = buildGroupModel({
      group: GROUP,
      resources: [...resources].reverse(),
      slots: [...slots].reverse(),
      secrets: [...secrets].reverse(),
      references: [...references].reverse(),
      now: NOW,
    });
    const ids = (built: GroupModel) =>
      built.sections.map((section) => [
        section.kind,
        section.rows.map((row) => row.resource.id),
      ]);
    expect(ids(reversed)).toEqual(ids(model()));
  });
});

describe("buildGroupModel edges", () => {
  test("references collapse to one edge per pair of top-level resources", () => {
    expect(edgeKeys(model())).toEqual(
      [
        `${api.id} -> ${kv.id}`,
        `${api.id} -> ${zetaDb.id}`,
        `${api.id} -> ${CORE_ID}`,
        `${MACROS_WEB_ID} -> ${kv.id}`,
        `${stripeHook.id} -> ${kv.id}`,
        `${web.id} -> ${zetaDb.id}`,
        `${web.id} -> ${files.id}`,
      ].sort(),
    );
  });

  test("a reference from a site to its own child is dropped as a self edge", () => {
    const built = model();
    expect(built.edges.some((e) => e.from === e.to)).toBe(false);
  });

  test("a reference to a secret in another group ends at that group's vault", () => {
    const built = buildGroupModel({
      group: GROUP,
      resources,
      slots,
      secrets,
      references: [reference(api.id, MACROS_SECRET_ID)],
      now: NOW,
    });
    expect(edgeKeys(built)).toEqual([`${api.id} -> ${MACROS_VAULT_ID}`]);
  });

  test("every edge end is a node", () => {
    const built = model();
    const nodeIds = new Set(built.nodes.map((n) => n.id));
    for (const e of built.edges) {
      expect(nodeIds.has(e.from)).toBe(true);
      expect(nodeIds.has(e.to)).toBe(true);
    }
  });
});

describe("buildGroupModel ghosts", () => {
  test("an outbound end in another group becomes a ghost node in block 9", () => {
    const built = model();
    expect(GHOST_BLOCK).toBe(9);
    const ghost = built.nodes.find((n) => n.id === CORE_ID);
    expect(ghost?.block).toBe(9);
    const meta = built.meta.get(CORE_ID);
    expect(meta?.ghost).toBe(true);
    expect(meta?.group).toBe("shared-data");
    expect(meta?.name).toBe("core");
    expect(meta?.type).toBe("Deniz.Data/postgresDatabases");
  });

  test("an inbound end in another group becomes a ghost node in block 9", () => {
    const built = model();
    expect(built.nodes.find((n) => n.id === MACROS_WEB_ID)?.block).toBe(9);
    const meta = built.meta.get(MACROS_WEB_ID);
    expect(meta?.ghost).toBe(true);
    expect(meta?.group).toBe("macros-prod");
    expect(meta?.type).toBe("Deniz.Web/sites");
  });

  test("the group's own nodes are not ghosts and sit before block 9", () => {
    const built = model();
    for (const own of [web, api, zetaDb, files, kv, stripeHook]) {
      const n = built.nodes.find((candidate) => candidate.id === own.id);
      expect(n).toBeDefined();
      expect(n?.block ?? Number.POSITIVE_INFINITY).toBeLessThan(9);
      const meta = built.meta.get(own.id);
      expect(meta?.ghost).toBe(false);
      expect(meta?.group).toBe(GROUP);
      expect(meta?.resource?.id).toBe(own.id);
    }
  });

  test("external endpoints sit in lane 0, block 1", () => {
    const n = model().nodes.find((candidate) => candidate.id === stripeHook.id);
    expect(n?.lane).toBe(0);
    expect(n?.block).toBe(1);
  });
});

describe("buildGroupModel row counts", () => {
  test("usedBy counts distinct top-level resources reading the row", () => {
    const built = model();
    expect(rowFor(built, zetaDb.id)?.usedBy).toBe(2);
    expect(rowFor(built, kv.id)?.usedBy).toBe(3);
    expect(rowFor(built, files.id)?.usedBy).toBe(1);
    expect(rowFor(built, api.id)?.usedBy).toBe(0);
  });

  test("uses counts distinct top-level resources the row reads, self edges excluded", () => {
    const built = model();
    expect(rowFor(built, api.id)?.uses).toBe(3);
    expect(rowFor(built, web.id)?.uses).toBe(2);
    expect(rowFor(built, web.id)?.usedBy).toBe(0);
    expect(rowFor(built, zetaDb.id)?.uses).toBe(0);
  });

  test("a vault counts its own secrets", () => {
    const built = model();
    expect(rowFor(built, kv.id)?.secretCount).toBe(5);
    expect(rowFor(built, kvTwo.id)?.secretCount).toBe(1);
  });

  test("a vault counts enabled secrets that are expired or expiring soon", () => {
    const built = model();
    expect(rowFor(built, kv.id)?.expiringCount).toBe(2);
    expect(rowFor(built, kvTwo.id)?.expiringCount).toBe(0);
  });

  test("a site lists its own slots as children", () => {
    const built = model();
    const childIds = (id: string) =>
      (rowFor(built, id)?.children ?? []).map((child) => child.id).sort();
    expect(childIds(web.id)).toEqual([webProduction.id, webStaging.id].sort());
    expect(childIds(api.id)).toEqual([apiProduction.id]);
  });

  test("non-site rows have no children and non-vault rows no secret counts", () => {
    const built = model();
    for (const id of [zetaDb.id, files.id, kv.id, stripeHook.id]) {
      expect(rowFor(built, id)?.children).toEqual([]);
    }
    for (const id of [web.id, zetaDb.id, files.id]) {
      expect(rowFor(built, id)?.secretCount).toBe(0);
      expect(rowFor(built, id)?.expiringCount).toBe(0);
    }
  });
});
