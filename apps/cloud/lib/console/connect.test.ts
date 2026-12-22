import { describe, expect, test } from "bun:test";

import type {
  Resource as BackingResource,
  ResourceCredentials,
  ResourceKind,
} from "@repo/schemas/cloud";
import type { Resource, ResourceType } from "@repo/schemas/platform";

import {
  backingLookup,
  connectSnippets,
  findBacking,
  HIDDEN_HOST,
  maskUrl,
  previewUrl,
  SECRET_MASK,
  snippetInput,
} from "./connect";
import { bucket, idOf, iso, NOW, site, vault } from "./test-fixtures";

const GROUP = "shortn-prod";

function common(type: ResourceType, name: string, physicalName: string | null) {
  const { type: _type, properties: _properties, ...rest } = bucket(GROUP, name);
  return { ...rest, id: idOf(GROUP, type, [name]), physicalName };
}

function postgresDb(options: {
  name?: string;
  physicalName?: string | null;
  database?: string;
  username?: string | null;
}): Resource {
  const name = options.name ?? "shortn-db";
  return {
    ...common(
      "Deniz.Data/postgresDatabases",
      name,
      options.physicalName ?? null,
    ),
    type: "Deniz.Data/postgresDatabases",
    properties: {
      server: "shared",
      placement: "platform",
      database: options.database ?? "shortn",
      username: options.username ?? null,
    },
  };
}

function mongoDb(options: {
  name?: string;
  physicalName?: string | null;
  database?: string;
  username?: string | null;
}): Resource {
  const name = options.name ?? "shortn-mongo";
  return {
    ...common("Deniz.Data/mongoDatabases", name, options.physicalName ?? null),
    type: "Deniz.Data/mongoDatabases",
    properties: {
      server: "shared",
      placement: "platform",
      database: options.database ?? "shortn",
      username: options.username ?? null,
    },
  };
}

function redisCache(options: {
  physicalName?: string | null;
  keyPrefix?: string | null;
  username?: string | null;
}): Resource {
  return {
    ...common(
      "Deniz.Data/redisCaches",
      "shortn-cache",
      options.physicalName ?? null,
    ),
    type: "Deniz.Data/redisCaches",
    properties: {
      server: "shared",
      placement: "platform",
      keyPrefix: options.keyPrefix ?? null,
      username: options.username ?? null,
    },
  };
}

function storageBucket(
  physicalName: string | null,
  bucketName: string,
): Resource {
  return {
    ...common("Deniz.Storage/buckets", "shortn-files", physicalName),
    type: "Deniz.Storage/buckets",
    properties: { bucket: bucketName },
  };
}

function searchIndex(
  name: string,
  indexPrefix: string,
  physicalName: string | null,
): Resource {
  return {
    ...common("Deniz.Search/meiliIndexes", name, physicalName),
    type: "Deniz.Search/meiliIndexes",
    properties: { indexPrefix, keyUid: null },
  };
}

let backingCounter = 0;

function backing(input: {
  kind: ResourceKind;
  name: string;
  database?: string | null;
  bucket?: string | null;
}): BackingResource {
  backingCounter += 1;
  return {
    id: `00000000-0000-4000-a000-${backingCounter.toString(16).padStart(12, "0")}`,
    kind: input.kind,
    name: input.name,
    engine: input.kind,
    bucket: input.bucket ?? null,
    database: input.database ?? null,
    username: null,
    connectionCount: 0,
    createdAt: iso(NOW),
  };
}

function credentials(
  kind: ResourceKind,
  values: Partial<Omit<ResourceCredentials, "resourceId" | "kind">>,
): ResourceCredentials {
  return {
    resourceId: "00000000-0000-4000-b000-000000000001",
    kind,
    url: null,
    host: null,
    port: null,
    username: null,
    password: null,
    database: null,
    bucket: null,
    accessKeyId: null,
    secretAccessKey: null,
    apiKey: null,
    ...values,
  };
}

describe("backingLookup", () => {
  test("a postgres database looks up postgres by database, physical name first", () => {
    expect(
      backingLookup(
        postgresDb({ physicalName: "proj_shortn", database: "shortn" }),
      ),
    ).toEqual({
      kind: "postgres",
      field: "database",
      values: ["proj_shortn", "shortn"],
    });
  });

  test("a mongo database looks up mongodb by database", () => {
    expect(
      backingLookup(
        mongoDb({ physicalName: "proj_shortn", database: "shortn" }),
      ),
    ).toEqual({
      kind: "mongodb",
      field: "database",
      values: ["proj_shortn", "shortn"],
    });
  });

  test("a redis cache looks up redis by database, physical name then key prefix", () => {
    expect(
      backingLookup(
        redisCache({ physicalName: "proj_cache", keyPrefix: "shortn" }),
      ),
    ).toEqual({
      kind: "redis",
      field: "database",
      values: ["proj_cache", "shortn"],
    });
  });

  test("a bucket looks up s3 by bucket, the bucket property first", () => {
    expect(
      backingLookup(storageBucket("shortn-files-x", "shortn-files")),
    ).toEqual({
      kind: "s3",
      field: "bucket",
      values: ["shortn-files", "shortn-files-x"],
    });
  });

  test("a search index looks up meilisearch by name, index prefix, physical name", () => {
    expect(
      backingLookup(searchIndex("shortn-search", "shortn", "shortn_idx")),
    ).toEqual({
      kind: "meilisearch",
      field: "name",
      values: ["shortn-search", "shortn", "shortn_idx"],
    });
  });

  test("null and empty values are dropped", () => {
    expect(
      backingLookup(postgresDb({ physicalName: null, database: "shortn" }))
        ?.values,
    ).toEqual(["shortn"]);
    expect(
      backingLookup(postgresDb({ physicalName: "proj", database: "" }))?.values,
    ).toEqual(["proj"]);
    expect(
      backingLookup(redisCache({ physicalName: "proj_cache", keyPrefix: null }))
        ?.values,
    ).toEqual(["proj_cache"]);
    expect(
      backingLookup(redisCache({ physicalName: "", keyPrefix: "p" }))?.values,
    ).toEqual(["p"]);
  });

  test("repeated values are kept once, in order", () => {
    expect(
      backingLookup(postgresDb({ physicalName: "shortn", database: "shortn" }))
        ?.values,
    ).toEqual(["shortn"]);
    expect(
      backingLookup(searchIndex("shortn", "shortn", "other"))?.values,
    ).toEqual(["shortn", "other"]);
  });

  test.each([
    ["a site", site(GROUP, "shortn-api")],
    ["a vault", vault(GROUP, "shortn-kv")],
  ])("is null for %s", (_label, resource) => {
    expect(backingLookup(resource)).toBeNull();
  });
});

describe("findBacking", () => {
  test("the first value with a match wins, whatever the candidate order", () => {
    const byDatabase = backing({
      kind: "postgres",
      name: "a",
      database: "shortn",
    });
    const byPhysical = backing({
      kind: "postgres",
      name: "b",
      database: "proj_shortn",
    });
    expect(
      findBacking([byDatabase, byPhysical], {
        kind: "postgres",
        field: "database",
        values: ["proj_shortn", "shortn"],
      }),
    ).toBe(byPhysical);
  });

  test("falls back to a later value", () => {
    const byDatabase = backing({
      kind: "postgres",
      name: "a",
      database: "shortn",
    });
    expect(
      findBacking([byDatabase], {
        kind: "postgres",
        field: "database",
        values: ["proj_shortn", "shortn"],
      }),
    ).toBe(byDatabase);
  });

  test("only candidates of the lookup's kind count", () => {
    const mongo = backing({
      kind: "mongodb",
      name: "m",
      database: "proj_shortn",
    });
    const pg = backing({ kind: "postgres", name: "p", database: "shortn" });
    expect(
      findBacking([mongo, pg], {
        kind: "postgres",
        field: "database",
        values: ["proj_shortn", "shortn"],
      }),
    ).toBe(pg);
  });

  test("compares the lookup's field", () => {
    const index = backing({ kind: "meilisearch", name: "shortn" });
    const wrongField = backing({ kind: "s3", name: "files", bucket: "other" });
    const right = backing({ kind: "s3", name: "other", bucket: "files" });
    expect(
      findBacking([index], {
        kind: "meilisearch",
        field: "name",
        values: ["shortn"],
      }),
    ).toBe(index);
    expect(
      findBacking([wrongField, right], {
        kind: "s3",
        field: "bucket",
        values: ["files"],
      }),
    ).toBe(right);
  });

  test("is null when nothing matches", () => {
    expect(
      findBacking([backing({ kind: "postgres", name: "a", database: "x" })], {
        kind: "postgres",
        field: "database",
        values: ["y"],
      }),
    ).toBeNull();
    expect(
      findBacking([], { kind: "redis", field: "database", values: ["y"] }),
    ).toBeNull();
  });
});

describe("maskUrl", () => {
  test("SECRET_MASK is eight bullets", () => {
    expect(SECRET_MASK).toBe("••••••••");
  });

  test("masks the password and keeps the user", () => {
    expect(maskUrl("postgresql://app:s3cret@db.example.com:5432/shortn")).toBe(
      `postgresql://app:${SECRET_MASK}@db.example.com:5432/shortn`,
    );
    expect(maskUrl("redis://default:pw@cache.example.com:6380")).toBe(
      `redis://default:${SECRET_MASK}@cache.example.com:6380`,
    );
  });

  test("a URL without a password is unchanged", () => {
    expect(maskUrl("postgresql://app@db.example.com/shortn")).toBe(
      "postgresql://app@db.example.com/shortn",
    );
    expect(maskUrl("https://search.example.com")).toBe(
      "https://search.example.com",
    );
  });

  test("text that is not a URL is unchanged", () => {
    expect(maskUrl("not a url")).toBe("not a url");
    expect(maskUrl("")).toBe("");
  });
});

describe("previewUrl", () => {
  test("HIDDEN_HOST is three middle dots", () => {
    expect(HIDDEN_HOST).toBe("···");
  });

  test("postgres falls back to the resource name for the user", () => {
    expect(
      previewUrl(postgresDb({ name: "shortn-db", database: "shortn" })),
    ).toBe(`postgresql://shortn-db:${SECRET_MASK}@${HIDDEN_HOST}/shortn`);
  });

  test("postgres uses its username when set", () => {
    expect(
      previewUrl(postgresDb({ username: "app", database: "shortn" })),
    ).toBe(`postgresql://app:${SECRET_MASK}@${HIDDEN_HOST}/shortn`);
  });

  test("mongo has the same shape with mongodb://", () => {
    expect(
      previewUrl(mongoDb({ name: "shortn-mongo", database: "events" })),
    ).toBe(`mongodb://shortn-mongo:${SECRET_MASK}@${HIDDEN_HOST}/events`);
    expect(previewUrl(mongoDb({ username: "svc", database: "events" }))).toBe(
      `mongodb://svc:${SECRET_MASK}@${HIDDEN_HOST}/events`,
    );
  });

  test("redis falls back to the default user", () => {
    expect(previewUrl(redisCache({}))).toBe(
      `redis://default:${SECRET_MASK}@${HIDDEN_HOST}`,
    );
    expect(previewUrl(redisCache({ username: "shortn" }))).toBe(
      `redis://shortn:${SECRET_MASK}@${HIDDEN_HOST}`,
    );
  });

  test("buckets and search indexes are https on the hidden host", () => {
    expect(previewUrl(storageBucket(null, "files"))).toBe(
      `https://${HIDDEN_HOST}`,
    );
    expect(previewUrl(searchIndex("idx", "idx", null))).toBe(
      `https://${HIDDEN_HOST}`,
    );
  });

  test("other types have none", () => {
    expect(previewUrl(site(GROUP, "shortn-api"))).toBeNull();
    expect(previewUrl(vault(GROUP, "shortn-kv"))).toBeNull();
  });
});

describe("snippetInput", () => {
  test("without credentials the url is the preview and there is no api key", () => {
    const resource = postgresDb({ database: "shortn" });
    const input = snippetInput(resource, null);
    expect(input.url).toBe(previewUrl(resource));
    expect(input.apiKey ?? null).toBeNull();
    expect(input.keyPrefix ?? null).toBeNull();
  });

  test("revealed credentials supply the url", () => {
    const url = "postgresql://app:pw@db.example.com:5432/shortn";
    expect(
      snippetInput(postgresDb({}), credentials("postgres", { url })).url,
    ).toBe(url);
  });

  test("credentials without a url fall back to the preview", () => {
    const resource = postgresDb({});
    expect(snippetInput(resource, credentials("postgres", {})).url).toBe(
      previewUrl(resource),
    );
  });

  test("redis carries its key prefix", () => {
    expect(
      snippetInput(redisCache({ keyPrefix: "shortn" }), null).keyPrefix,
    ).toBe("shortn");
  });

  test("a bucket takes the bucket from the credentials, else its property", () => {
    expect(snippetInput(storageBucket(null, "files"), null).bucket).toBe(
      "files",
    );
    expect(
      snippetInput(storageBucket(null, "files"), credentials("s3", {})).bucket,
    ).toBe("files");
    expect(
      snippetInput(
        storageBucket(null, "files"),
        credentials("s3", { bucket: "revealed" }),
      ).bucket,
    ).toBe("revealed");
  });

  test("a search index takes the api key from the credentials", () => {
    expect(
      snippetInput(
        searchIndex("idx", "idx", null),
        credentials("meilisearch", { apiKey: "k" }),
      ).apiKey,
    ).toBe("k");
  });
});

function ids(type: Resource["type"]): string[] {
  return connectSnippets(type, { url: null }).map((s) => s.id);
}

function snippet(
  type: Resource["type"],
  input: Parameters<typeof connectSnippets>[1],
  id: string,
): string {
  const found = connectSnippets(type, input).find((s) => s.id === id);
  if (found === undefined) throw new Error(`no ${id} snippet for ${type}`);
  return found.code;
}

describe("connectSnippets", () => {
  test.each([
    ["Deniz.Data/postgresDatabases", ["env", "psql", "drizzle", "prisma"]],
    ["Deniz.Data/mongoDatabases", ["env", "mongosh", "mongoose", "prisma"]],
    ["Deniz.Data/redisCaches", ["env", "redis-cli", "ioredis"]],
    ["Deniz.Storage/buckets", ["env", "aws", "sdk"]],
    ["Deniz.Search/meiliIndexes", ["env", "curl", "meilisearch"]],
  ] as const)("%s offers %j in order", (type, expected) => {
    expect(ids(type)).toEqual([...expected]);
  });

  test.each([
    "Deniz.Web/sites",
    "Deniz.KeyVault/vaults",
    "Deniz.External/endpoints",
  ] as const)("%s has nothing to connect to", (type) => {
    expect(connectSnippets(type, { url: "https://x" })).toEqual([]);
  });

  test("every snippet has a label and code", () => {
    for (const type of [
      "Deniz.Data/postgresDatabases",
      "Deniz.Data/mongoDatabases",
      "Deniz.Data/redisCaches",
      "Deniz.Storage/buckets",
      "Deniz.Search/meiliIndexes",
    ] as const) {
      for (const s of connectSnippets(type, { url: null })) {
        expect(s.label.length).toBeGreaterThan(0);
        expect(s.code.length).toBeGreaterThan(0);
      }
    }
  });

  test("the .env lines name the conventional variables, double-quoted", () => {
    expect(
      snippet(
        "Deniz.Data/postgresDatabases",
        { url: "postgresql://u:p@h:5432/d" },
        "env",
      ),
    ).toContain('DATABASE_URL="postgresql://u:p@h:5432/d"');
    expect(
      snippet(
        "Deniz.Data/mongoDatabases",
        { url: "mongodb://u:p@h:27018/d" },
        "env",
      ),
    ).toContain('MONGODB_URI="mongodb://u:p@h:27018/d"');
    expect(
      snippet("Deniz.Data/redisCaches", { url: "redis://u:p@h:6380" }, "env"),
    ).toContain('REDIS_URL="redis://u:p@h:6380"');
  });

  test("a bucket's .env names the endpoint and the bucket", () => {
    const env = snippet(
      "Deniz.Storage/buckets",
      { url: "https://s3.example.com", bucket: "files" },
      "env",
    );
    expect(env).toContain('S3_ENDPOINT="https://s3.example.com"');
    expect(env).toContain('S3_BUCKET="files"');
  });

  test("a search index's .env names the url and the key", () => {
    const env = snippet(
      "Deniz.Search/meiliIndexes",
      { url: "https://search.example.com", apiKey: "k-123" },
      "env",
    );
    expect(env).toContain('MEILI_URL="https://search.example.com"');
    expect(env).toContain('MEILI_KEY="k-123"');
  });

  test("a search index's .env masks the key until it is revealed", () => {
    expect(
      snippet(
        "Deniz.Search/meiliIndexes",
        { url: "https://search.example.com", apiKey: null },
        "env",
      ),
    ).toContain(`MEILI_KEY="${SECRET_MASK}"`);
  });

  test("double quotes inside a value are escaped", () => {
    expect(
      snippet(
        "Deniz.Data/postgresDatabases",
        { url: 'postgresql://u:pa"ss@h/d' },
        "env",
      ),
    ).toContain('DATABASE_URL="postgresql://u:pa\\"ss@h/d"');
  });

  test.each([
    ["Deniz.Data/postgresDatabases", "DATABASE_URL"],
    ["Deniz.Data/mongoDatabases", "MONGODB_URI"],
    ["Deniz.Data/redisCaches", "REDIS_URL"],
  ] as const)("%s uses a placeholder url when there is none", (type, name) => {
    expect(snippet(type, { url: null }, "env")).toMatch(
      new RegExp(`${name}="[^"]+"`),
    );
  });

  test("a redis key prefix adds REDIS_KEY_PREFIX and the ioredis keyPrefix", () => {
    const input = { url: "redis://u:p@h:6380", keyPrefix: "p" };
    expect(snippet("Deniz.Data/redisCaches", input, "env")).toContain(
      'REDIS_KEY_PREFIX="p:"',
    );
    expect(snippet("Deniz.Data/redisCaches", input, "ioredis")).toContain(
      'keyPrefix: "p:"',
    );
  });

  test("without a key prefix neither appears", () => {
    for (const keyPrefix of [null, undefined]) {
      const input = { url: "redis://u:p@h:6380", keyPrefix };
      expect(snippet("Deniz.Data/redisCaches", input, "env")).not.toContain(
        "REDIS_KEY_PREFIX",
      );
      expect(snippet("Deniz.Data/redisCaches", input, "ioredis")).not.toContain(
        "keyPrefix",
      );
    }
  });
});
