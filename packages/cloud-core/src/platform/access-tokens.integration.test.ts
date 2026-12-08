import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  ACCESS_TOKEN_LISTED_PREFIX_LENGTH,
  accessTokenSchema,
  accessTokenSecretSchema,
} from "@repo/schemas/platform";
import { eq, sql } from "drizzle-orm";

import { createDb } from "../db";
import { platformAccessTokens, users } from "../db/schema";
import { CloudCoreError } from "../errors";
import {
  createAccessToken,
  hashAccessToken,
  listAccessTokens,
  resolveAccessToken,
  revokeAccessToken,
  touchAccessToken,
} from "./index";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the users and access token tables are truncated.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const DAY_MS = 24 * 60 * 60 * 1000;

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CloudCoreError) return error.code;
    throw error;
  }
  throw new Error("expected a CloudCoreError");
}

describeDb("platform access tokens store", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 1,
  });
  let owner = "";
  let other = "";

  async function seedOwner(username: string): Promise<string> {
    const id = crypto.randomUUID();
    const now = new Date();
    await db.insert(users).values({
      id,
      createdAt: now,
      email: `${username}@example.com`,
      passwordHash: "unused",
      role: "superuser",
      status: "active",
      totpEnabled: true,
      updatedAt: now,
      username,
    });
    return id;
  }

  async function storedRow(id: string) {
    const [row] = await db
      .select()
      .from(platformAccessTokens)
      .where(eq(platformAccessTokens.id, id));
    if (row === undefined) throw new Error(`no row for ${id}`);
    return row;
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${platformAccessTokens}, ${users} CASCADE`,
    );
    owner = await seedOwner("pat-store-owner");
    other = await seedOwner("pat-store-other");
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  describe("create", () => {
    test("returns a dzp_ secret of 40 base62 characters and its listed prefix", async () => {
      const created = await createAccessToken(db, owner, {
        name: "laptop",
        scope: "read",
        expiresInDays: null,
      });
      expect(created.token).toMatch(/^dzp_[0-9A-Za-z]{40}$/);
      expect(accessTokenSecretSchema.safeParse(created.token).success).toBe(
        true,
      );
      expect(created.accessToken.prefix).toBe(
        created.token.slice(0, ACCESS_TOKEN_LISTED_PREFIX_LENGTH),
      );
      expect(created.accessToken.prefix).toHaveLength(8);
      expect(accessTokenSchema.parse(created.accessToken)).toEqual(
        created.accessToken,
      );
    });

    test("carries the name and scope, with no expiry and no last use", async () => {
      const created = await createAccessToken(db, owner, {
        name: "ci",
        scope: "write",
        expiresInDays: null,
      });
      expect(created.accessToken.name).toBe("ci");
      expect(created.accessToken.scope).toBe("write");
      expect(created.accessToken.expiresAt).toBeNull();
      expect(created.accessToken.lastUsedAt).toBeNull();
    });

    test("expires exactly N days after the given creation time", async () => {
      const now = new Date("2026-12-01T10:00:00.000Z");
      const created = await createAccessToken(
        db,
        owner,
        { name: "thirty", scope: "read", expiresInDays: 30 },
        now,
      );
      expect(created.accessToken.expiresAt).not.toBeNull();
      expect(Date.parse(created.accessToken.expiresAt ?? "")).toBe(
        now.getTime() + 30 * DAY_MS,
      );
      expect(Date.parse(created.accessToken.createdAt)).toBe(now.getTime());
    });

    test("issues a different secret every time", async () => {
      const secrets = new Set<string>();
      for (let index = 0; index < 5; index += 1) {
        const created = await createAccessToken(db, owner, {
          name: `distinct-${index}`,
          scope: "read",
          expiresInDays: null,
        });
        secrets.add(created.token);
      }
      expect(secrets.size).toBe(5);
    });

    test("stores only the sha256 of the secret, never the secret", async () => {
      const created = await createAccessToken(db, owner, {
        name: "hashed",
        scope: "read",
        expiresInDays: null,
      });
      const row = await storedRow(created.accessToken.id);
      expect(row.tokenHash).toBe(sha256Hex(created.token));
      expect(JSON.stringify(row)).not.toContain(created.token);
    });
  });

  describe("hashAccessToken", () => {
    test("is the hex sha256 of the secret", () => {
      const secret = `dzp_${"aB3".repeat(13)}x`;
      expect(hashAccessToken(secret)).toBe(sha256Hex(secret));
    });
  });

  describe("list", () => {
    test("lists the owner's unrevoked tokens, newest first", async () => {
      const base = new Date("2026-11-01T00:00:00.000Z").getTime();
      const first = await createAccessToken(
        db,
        other,
        { name: "first", scope: "read", expiresInDays: null },
        new Date(base),
      );
      const second = await createAccessToken(
        db,
        other,
        { name: "second", scope: "write", expiresInDays: null },
        new Date(base + 1_000),
      );
      const third = await createAccessToken(
        db,
        other,
        { name: "third", scope: "read", expiresInDays: null },
        new Date(base + 2_000),
      );
      await revokeAccessToken(db, other, second.accessToken.id);

      const listed = await listAccessTokens(db, other);
      expect(listed.map((token) => token.id)).toEqual([
        third.accessToken.id,
        first.accessToken.id,
      ]);
    });

    test("never lists another owner's tokens", async () => {
      const mine = await createAccessToken(db, owner, {
        name: "owner-only",
        scope: "read",
        expiresInDays: null,
      });
      const listed = await listAccessTokens(db, other);
      expect(listed.map((token) => token.id)).not.toContain(
        mine.accessToken.id,
      );
    });

    test("never carries the secret or its hash", async () => {
      const created = await createAccessToken(db, owner, {
        name: "list-redaction",
        scope: "write",
        expiresInDays: 7,
      });
      const serialised = JSON.stringify(await listAccessTokens(db, owner));
      expect(serialised).not.toContain(created.token);
      expect(serialised).not.toContain(sha256Hex(created.token));
    });
  });

  describe("resolve", () => {
    test("resolves a live secret to its id, owner and scope", async () => {
      const created = await createAccessToken(db, owner, {
        name: "resolvable",
        scope: "write",
        expiresInDays: null,
      });
      expect(await resolveAccessToken(db, created.token)).toEqual({
        id: created.accessToken.id,
        ownerUserId: owner,
        scope: "write",
      });
    });

    test("resolves nothing for a well-formed secret that was never issued", async () => {
      expect(await resolveAccessToken(db, `dzp_${"Z".repeat(40)}`)).toBeNull();
    });

    test("resolves nothing for a secret one character off", async () => {
      const created = await createAccessToken(db, owner, {
        name: "tampered",
        scope: "read",
        expiresInDays: null,
      });
      const last = created.token.at(-1) === "a" ? "b" : "a";
      const tampered = `${created.token.slice(0, -1)}${last}`;
      expect(await resolveAccessToken(db, tampered)).toBeNull();
    });

    test("resolves nothing once revoked", async () => {
      const created = await createAccessToken(db, owner, {
        name: "revoked",
        scope: "read",
        expiresInDays: null,
      });
      await revokeAccessToken(db, owner, created.accessToken.id);
      expect(await resolveAccessToken(db, created.token)).toBeNull();
    });

    test("resolves until the expiry instant and nothing after it", async () => {
      const issued = new Date("2026-12-01T00:00:00.000Z");
      const created = await createAccessToken(
        db,
        owner,
        { name: "expiring", scope: "read", expiresInDays: 1 },
        issued,
      );
      const expiry = issued.getTime() + DAY_MS;
      expect(
        await resolveAccessToken(db, created.token, new Date(expiry - 1_000)),
      ).not.toBeNull();
      expect(
        await resolveAccessToken(db, created.token, new Date(expiry + 1_000)),
      ).toBeNull();
    });
  });

  describe("revoke", () => {
    test("a second revoke of the same token is ACCESS_TOKEN_NOT_FOUND", async () => {
      const created = await createAccessToken(db, owner, {
        name: "twice",
        scope: "read",
        expiresInDays: null,
      });
      await revokeAccessToken(db, owner, created.accessToken.id);
      expect(
        await codeOf(revokeAccessToken(db, owner, created.accessToken.id)),
      ).toBe("ACCESS_TOKEN_NOT_FOUND");
    });

    test("an owner cannot revoke another owner's token", async () => {
      const created = await createAccessToken(db, owner, {
        name: "not-yours",
        scope: "read",
        expiresInDays: null,
      });
      expect(
        await codeOf(revokeAccessToken(db, other, created.accessToken.id)),
      ).toBe("ACCESS_TOKEN_NOT_FOUND");
      expect(await resolveAccessToken(db, created.token)).not.toBeNull();
    });
  });

  describe("touch", () => {
    test("records the first use and does not advance within 60 seconds", async () => {
      const created = await createAccessToken(db, owner, {
        name: "touched",
        scope: "read",
        expiresInDays: null,
      });
      const first = new Date("2026-12-05T12:00:00.000Z");
      await touchAccessToken(db, created.accessToken.id, first);
      expect((await storedRow(created.accessToken.id)).lastUsedAt).toEqual(
        first,
      );

      await touchAccessToken(
        db,
        created.accessToken.id,
        new Date(first.getTime() + 30_000),
      );
      expect((await storedRow(created.accessToken.id)).lastUsedAt).toEqual(
        first,
      );

      const later = new Date(first.getTime() + 61_000);
      await touchAccessToken(db, created.accessToken.id, later);
      expect((await storedRow(created.accessToken.id)).lastUsedAt).toEqual(
        later,
      );
    });
  });
});
