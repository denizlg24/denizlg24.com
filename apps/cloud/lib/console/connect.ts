import type {
  Resource as BackingResource,
  ResourceCredentials,
  ResourceKind,
} from "@repo/schemas/cloud";
import type { Resource } from "@repo/schemas/platform";

/**
 * Registry rows carry no credential and no backing id, so the console finds
 * the legacy resource a registry row is backed by through the same list the
 * deploy API already serves, then reveals its credentials with the existing
 * (audited) POST.
 */
export interface BackingLookup {
  kind: ResourceKind;
  /** The legacy field compared against `values`. */
  field: "database" | "bucket" | "name";
  /** Candidate values in priority order; the first that matches wins. */
  values: string[];
}

function present(values: readonly (string | null | undefined)[]): string[] {
  return [
    ...new Set(values.filter((value): value is string => Boolean(value))),
  ];
}

export function backingLookup(resource: Resource): BackingLookup | null {
  switch (resource.type) {
    case "Deniz.Data/postgresDatabases":
      return {
        kind: "postgres",
        field: "database",
        values: present([resource.physicalName, resource.properties.database]),
      };
    case "Deniz.Data/mongoDatabases":
      return {
        kind: "mongodb",
        field: "database",
        values: present([resource.physicalName, resource.properties.database]),
      };
    case "Deniz.Data/redisCaches":
      return {
        kind: "redis",
        field: "database",
        values: present([resource.physicalName, resource.properties.keyPrefix]),
      };
    case "Deniz.Storage/buckets":
      return {
        kind: "s3",
        field: "bucket",
        values: present([resource.properties.bucket, resource.physicalName]),
      };
    case "Deniz.Search/meiliIndexes":
      return {
        kind: "meilisearch",
        field: "name",
        values: present([
          resource.name,
          resource.properties.indexPrefix,
          resource.physicalName,
        ]),
      };
    default:
      return null;
  }
}

export function findBacking(
  candidates: readonly BackingResource[],
  lookup: BackingLookup,
): BackingResource | null {
  const ofKind = candidates.filter(
    (candidate) => candidate.kind === lookup.kind,
  );
  for (const value of lookup.values) {
    const found = ofKind.find((candidate) => candidate[lookup.field] === value);
    if (found) return found;
  }
  return null;
}

export const SECRET_MASK = "••••••••";

/**
 * A URL with its password (and any `key`/`token` style query secret) replaced
 * by the mask; the username stays. Anything that does not parse as a URL is
 * returned unchanged.
 */
export function maskUrl(url: string): string {
  const match = /^([a-z][a-z0-9+.-]*:\/\/)([^@/?#]*)@(.*)$/i.exec(url);
  if (!match) return url;
  const [, scheme = "", userinfo = "", rest = ""] = match;
  const colon = userinfo.indexOf(":");
  if (colon === -1) return url;
  return `${scheme}${userinfo.slice(0, colon)}:${SECRET_MASK}@${rest}`;
}

export type SnippetLanguage = "shell" | "ts" | "prisma" | "env";

export interface ConnectSnippet {
  id: string;
  label: string;
  language: SnippetLanguage;
  code: string;
}

export const ENV_NAME: Partial<Record<Resource["type"], string>> = {
  "Deniz.Data/postgresDatabases": "DATABASE_URL",
  "Deniz.Data/mongoDatabases": "MONGODB_URI",
  "Deniz.Data/redisCaches": "REDIS_URL",
  "Deniz.Storage/buckets": "S3_BUCKET",
  "Deniz.Search/meiliIndexes": "MEILI_URL",
};

/** What a snippet is filled from: revealed credentials, else placeholders. */
export interface SnippetInput {
  /** The connection URL; null until revealed (a placeholder is used). */
  url: string | null;
  /** Redis key prefix (ACLs only allow `<prefix>:*`). */
  keyPrefix?: string | null;
  bucket?: string | null;
  /** Meilisearch API key, when revealed. */
  apiKey?: string | null;
}

const PLACEHOLDER_URL: Record<string, string> = {
  "Deniz.Data/postgresDatabases": "postgresql://user:password@host:5432/db",
  "Deniz.Data/mongoDatabases": "mongodb://user:password@host:27017/db",
  "Deniz.Data/redisCaches": "redis://user:password@host:6379",
  "Deniz.Storage/buckets": "https://s3.example",
  "Deniz.Search/meiliIndexes": "https://search.example",
};

function quoted(value: string): string {
  return `"${value.replaceAll('"', '\\"')}"`;
}

/**
 * The Connect tabs for a resource type, in display order: the `.env` line
 * first, then the engine's CLI, then client libraries. Empty for types with
 * nothing to connect to.
 */
export function connectSnippets(
  type: Resource["type"],
  input: SnippetInput,
): ConnectSnippet[] {
  const url = input.url ?? PLACEHOLDER_URL[type] ?? "";
  const env = ENV_NAME[type];
  switch (type) {
    case "Deniz.Data/postgresDatabases":
      return [
        {
          id: "env",
          label: ".env",
          language: "env",
          code: `${env}=${quoted(url)}`,
        },
        {
          id: "psql",
          label: "psql",
          language: "shell",
          code: `psql ${quoted(url)}`,
        },
        {
          id: "drizzle",
          label: "Drizzle",
          language: "ts",
          code: [
            'import { drizzle } from "drizzle-orm/node-postgres";',
            "",
            `export const db = drizzle(process.env.${env}!);`,
          ].join("\n"),
        },
        {
          id: "prisma",
          label: "Prisma",
          language: "prisma",
          code: [
            "datasource db {",
            '  provider = "postgresql"',
            `  url      = env("${env}")`,
            "}",
          ].join("\n"),
        },
      ];
    case "Deniz.Data/mongoDatabases":
      return [
        {
          id: "env",
          label: ".env",
          language: "env",
          code: `${env}=${quoted(url)}`,
        },
        {
          id: "mongosh",
          label: "mongosh",
          language: "shell",
          code: `mongosh ${quoted(url)}`,
        },
        {
          id: "mongoose",
          label: "Mongoose",
          language: "ts",
          code: [
            'import mongoose from "mongoose";',
            "",
            `await mongoose.connect(process.env.${env}!);`,
          ].join("\n"),
        },
        {
          id: "prisma",
          label: "Prisma",
          language: "prisma",
          code: [
            "datasource db {",
            '  provider = "mongodb"',
            `  url      = env("${env}")`,
            "}",
          ].join("\n"),
        },
      ];
    case "Deniz.Data/redisCaches": {
      const prefix = input.keyPrefix ? `${input.keyPrefix}:` : null;
      return [
        {
          id: "env",
          label: ".env",
          language: "env",
          code: [
            `${env}=${quoted(url)}`,
            ...(prefix ? [`REDIS_KEY_PREFIX=${quoted(prefix)}`] : []),
          ].join("\n"),
        },
        {
          id: "redis-cli",
          label: "redis-cli",
          language: "shell",
          code: `redis-cli -u ${quoted(url)}`,
        },
        {
          id: "ioredis",
          label: "ioredis",
          language: "ts",
          code: [
            'import Redis from "ioredis";',
            "",
            prefix
              ? `export const redis = new Redis(process.env.${env}!, {\n  keyPrefix: ${quoted(prefix)},\n});`
              : `export const redis = new Redis(process.env.${env}!);`,
          ].join("\n"),
        },
      ];
    }
    case "Deniz.Storage/buckets": {
      const bucket = input.bucket ?? "bucket";
      return [
        {
          id: "env",
          label: ".env",
          language: "env",
          code: [
            `S3_ENDPOINT=${quoted(url)}`,
            `S3_BUCKET=${quoted(bucket)}`,
          ].join("\n"),
        },
        {
          id: "aws",
          label: "aws",
          language: "shell",
          code: `aws s3 ls s3://${bucket} --endpoint-url ${url}`,
        },
        {
          id: "sdk",
          label: "AWS SDK",
          language: "ts",
          code: [
            'import { S3Client } from "@aws-sdk/client-s3";',
            "",
            "export const s3 = new S3Client({",
            "  endpoint: process.env.S3_ENDPOINT,",
            "  region: process.env.S3_REGION,",
            "  forcePathStyle: true,",
            "});",
          ].join("\n"),
        },
      ];
    }
    case "Deniz.Search/meiliIndexes":
      return [
        {
          id: "env",
          label: ".env",
          language: "env",
          code: [
            `MEILI_URL=${quoted(url)}`,
            `MEILI_KEY=${quoted(input.apiKey ?? SECRET_MASK)}`,
          ].join("\n"),
        },
        {
          id: "curl",
          label: "curl",
          language: "shell",
          code: `curl ${url}/indexes \\\n  -H "Authorization: Bearer $MEILI_KEY"`,
        },
        {
          id: "meilisearch",
          label: "meilisearch-js",
          language: "ts",
          code: [
            'import { MeiliSearch } from "meilisearch";',
            "",
            "export const search = new MeiliSearch({",
            "  host: process.env.MEILI_URL!,",
            "  apiKey: process.env.MEILI_KEY,",
            "});",
          ].join("\n"),
        },
      ];
    default:
      return [];
  }
}

/** Stands in for the host until credentials are revealed. */
export const HIDDEN_HOST = "···";

/**
 * What a hero shows before anything is revealed: the scheme, the username and
 * database the registry already knows, the password masked and the host
 * hidden (only the reveal knows which public host to give). Null for types
 * that have no connection URL.
 */
export function previewUrl(resource: Resource): string | null {
  switch (resource.type) {
    case "Deniz.Data/postgresDatabases": {
      const user = resource.properties.username ?? resource.name;
      return `postgresql://${user}:${SECRET_MASK}@${HIDDEN_HOST}/${resource.properties.database}`;
    }
    case "Deniz.Data/mongoDatabases": {
      const user = resource.properties.username ?? resource.name;
      return `mongodb://${user}:${SECRET_MASK}@${HIDDEN_HOST}/${resource.properties.database}`;
    }
    case "Deniz.Data/redisCaches": {
      const user = resource.properties.username ?? "default";
      return `redis://${user}:${SECRET_MASK}@${HIDDEN_HOST}`;
    }
    case "Deniz.Storage/buckets":
    case "Deniz.Search/meiliIndexes":
      return `https://${HIDDEN_HOST}`;
    default:
      return null;
  }
}

/** Snippet input from revealed credentials (or none yet) for a resource. */
export function snippetInput(
  resource: Resource,
  credentials: ResourceCredentials | null,
): SnippetInput {
  return {
    url: credentials?.url ?? previewUrl(resource),
    keyPrefix:
      resource.type === "Deniz.Data/redisCaches"
        ? resource.properties.keyPrefix
        : null,
    bucket:
      credentials?.bucket ??
      (resource.type === "Deniz.Storage/buckets"
        ? resource.properties.bucket
        : null),
    apiKey: credentials?.apiKey ?? null,
  };
}
