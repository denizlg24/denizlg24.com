import { afterEach, describe, expect, it } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Hono } from "hono";

import type { ResolvedS3Credential, S3CredentialProvider } from "./credentials";
import {
  renderS3ReadCacheMetrics,
  S3ReadCache,
  type S3ReadCacheConfig,
  type S3ReadCacheStats,
} from "./read-cache";
import { initializeS3, type S3ApiConfig, s3Routes } from "./routes";
import type { S3StoreConfig } from "./store";

const REGION = "eu-west-1";
const ACCESS_KEY = "DCS3READCACHETEST";
const SECRET_KEY = "read-cache-secret-access-key";
const MIB = 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const UNSIGNED_PAYLOAD = "UNSIGNED-PAYLOAD";
const PRESIGNED_CACHE_CONTROL = "private, no-store";
const NO_FILL_SETTLE_MS = 300;
const VOLATILE_HEADERS = new Set(["date", "x-amz-request-id", "x-amz-id-2"]);

type Bytes = Uint8Array<ArrayBuffer>;

class MemoryCredentialProvider implements S3CredentialProvider {
  private readonly credential: ResolvedS3Credential = {
    id: "60000000-0000-4000-8000-000000000006",
    accessKeyId: ACCESS_KEY,
    secretAccessKey: SECRET_KEY,
    projectId: null,
    allowedBucket: null,
  };

  async resolve(accessKeyId: string): Promise<ResolvedS3Credential | null> {
    return accessKeyId === ACCESS_KEY ? this.credential : null;
  }

  markUsed(): void {}
}

function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function md5Hex(data: Uint8Array): string {
  return createHash("md5").update(data).digest("hex");
}

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

function rfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function canonicalQuery(pairs: Array<[string, string]>): string {
  return pairs
    .map(([key, value]): [string, string] => [rfc3986(key), rfc3986(value)])
    .sort((a, b) =>
      a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1,
    )
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
}

function amzTimestamp(): { amzDate: string; date: string } {
  const amzDate = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  return { amzDate, date: amzDate.slice(0, 8) };
}

function signature(date: string, stringToSign: string): string {
  const dateKey = hmac(`AWS4${SECRET_KEY}`, date);
  const regionKey = hmac(dateKey, REGION);
  const serviceKey = hmac(regionKey, "s3");
  const signingKey = hmac(serviceKey, "aws4_request");
  return createHmac("sha256", signingKey).update(stringToSign).digest("hex");
}

function objectPath(bucket: string, key: string): string {
  return `/v2/${bucket}/${key.split("/").map(rfc3986).join("/")}`;
}

function bytesOf(length: number, seed: number): Bytes {
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) {
    bytes[index] = (index * 31 + seed * 17 + 7) % 251;
  }
  return bytes;
}

function text(value: string): Bytes {
  return new TextEncoder().encode(value);
}

interface Captured {
  status: number;
  headers: Record<string, string>;
  body: Bytes;
}

async function capture(response: Response): Promise<Captured> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    if (!VOLATILE_HEADERS.has(name.toLowerCase())) {
      headers[name.toLowerCase()] = value;
    }
  });
  return {
    status: response.status,
    headers,
    body: new Uint8Array(await response.arrayBuffer()),
  };
}

interface SignedRequest {
  method: string;
  path: string;
  query?: Array<[string, string]>;
  headers?: Record<string, string>;
  body?: Bytes;
}

class S3Endpoint {
  constructor(
    readonly base: string,
    private readonly host: string,
  ) {}

  async send(request: SignedRequest): Promise<Response> {
    const { amzDate, date } = amzTimestamp();
    const payloadHash = sha256Hex(request.body ?? new Uint8Array());
    const headers: Record<string, string> = {
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
    };
    for (const [name, value] of Object.entries(request.headers ?? {})) {
      headers[name.toLowerCase()] = value;
    }
    const signed: Record<string, string> = { ...headers, host: this.host };
    const names = Object.keys(signed).sort();
    const canonicalHeaders = names
      .map((name) => `${name}:${(signed[name] ?? "").trim()}\n`)
      .join("");
    const signedHeaders = names.join(";");
    const query = canonicalQuery(request.query ?? []);
    const canonicalRequest = [
      request.method,
      request.path,
      query,
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join("\n");
    const scope = `${date}/${REGION}/s3/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      scope,
      sha256Hex(canonicalRequest),
    ].join("\n");
    headers.authorization = `AWS4-HMAC-SHA256 Credential=${ACCESS_KEY}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature(date, stringToSign)}`;
    return fetch(`${this.base}${request.path}${query ? `?${query}` : ""}`, {
      method: request.method,
      headers,
      body: request.body,
    });
  }

  async presigned(
    method: "GET" | "HEAD",
    path: string,
    extraQuery: Array<[string, string]> = [],
    headers: Record<string, string> = {},
  ): Promise<Response> {
    const { amzDate, date } = amzTimestamp();
    const scope = `${date}/${REGION}/s3/aws4_request`;
    const pairs: Array<[string, string]> = [
      ...extraQuery,
      ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
      ["X-Amz-Credential", `${ACCESS_KEY}/${scope}`],
      ["X-Amz-Date", amzDate],
      ["X-Amz-Expires", "300"],
      ["X-Amz-SignedHeaders", "host"],
    ];
    const query = canonicalQuery(pairs);
    const canonicalRequest = [
      method,
      path,
      query,
      `host:${this.host}\n`,
      "host",
      UNSIGNED_PAYLOAD,
    ].join("\n");
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      scope,
      sha256Hex(canonicalRequest),
    ].join("\n");
    const sig = signature(date, stringToSign);
    return fetch(`${this.base}${path}?${query}&X-Amz-Signature=${sig}`, {
      method,
      headers,
    });
  }

  async createBucket(bucket: string): Promise<void> {
    const response = await this.send({ method: "PUT", path: `/v2/${bucket}` });
    await response.arrayBuffer();
    expect(response.status).toBe(200);
  }

  async put(
    bucket: string,
    key: string,
    body: Bytes,
    headers: Record<string, string> = {},
  ): Promise<Captured> {
    const response = await capture(
      await this.send({
        method: "PUT",
        path: objectPath(bucket, key),
        headers,
        body,
      }),
    );
    expect(response.status).toBe(200);
    return response;
  }

  async get(
    bucket: string,
    key: string,
    headers: Record<string, string> = {},
  ): Promise<Captured> {
    return capture(
      await this.send({
        method: "GET",
        path: objectPath(bucket, key),
        headers,
      }),
    );
  }

  async head(
    bucket: string,
    key: string,
    headers: Record<string, string> = {},
  ): Promise<Captured> {
    return capture(
      await this.send({
        method: "HEAD",
        path: objectPath(bucket, key),
        headers,
      }),
    );
  }

  async deleteObject(bucket: string, key: string): Promise<number> {
    const response = await this.send({
      method: "DELETE",
      path: objectPath(bucket, key),
    });
    await response.arrayBuffer();
    return response.status;
  }

  async deleteObjects(bucket: string, keys: string[]): Promise<number> {
    const body = text(
      `<?xml version="1.0" encoding="UTF-8"?><Delete>${keys
        .map((key) => `<Object><Key>${key}</Key></Object>`)
        .join("")}</Delete>`,
    );
    const response = await this.send({
      method: "POST",
      path: `/v2/${bucket}`,
      query: [["delete", ""]],
      headers: {
        "content-md5": createHash("md5").update(body).digest("base64"),
        "content-type": "application/xml",
      },
      body,
    });
    await response.arrayBuffer();
    return response.status;
  }

  async copyObject(
    bucket: string,
    sourceKey: string,
    targetKey: string,
  ): Promise<number> {
    const response = await this.send({
      method: "PUT",
      path: objectPath(bucket, targetKey),
      headers: { "x-amz-copy-source": `/${bucket}/${sourceKey}` },
    });
    await response.arrayBuffer();
    return response.status;
  }

  async multipartUpload(
    bucket: string,
    key: string,
    parts: Bytes[],
  ): Promise<number> {
    const path = objectPath(bucket, key);
    const created = await this.send({
      method: "POST",
      path,
      query: [["uploads", ""]],
    });
    const createdXml = await created.text();
    expect(created.status).toBe(200);
    const uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(createdXml)?.[1];
    if (!uploadId) throw new Error(`no UploadId in ${createdXml}`);
    const etags: string[] = [];
    for (const [index, part] of parts.entries()) {
      const uploaded = await this.send({
        method: "PUT",
        path,
        query: [
          ["partNumber", String(index + 1)],
          ["uploadId", uploadId],
        ],
        body: part,
      });
      await uploaded.arrayBuffer();
      expect(uploaded.status).toBe(200);
      const etag = uploaded.headers.get("etag");
      if (!etag) throw new Error("part upload returned no ETag");
      etags.push(etag);
    }
    const completeBody = text(
      `<CompleteMultipartUpload>${etags
        .map(
          (etag, index) =>
            `<Part><PartNumber>${index + 1}</PartNumber><ETag>${etag}</ETag></Part>`,
        )
        .join("")}</CompleteMultipartUpload>`,
    );
    const completed = await this.send({
      method: "POST",
      path,
      query: [["uploadId", uploadId]],
      headers: { "content-type": "application/xml" },
      body: completeBody,
    });
    await completed.arrayBuffer();
    return completed.status;
  }
}

type CacheOptions = Partial<Omit<S3ReadCacheConfig, "dir">>;

interface Harness {
  root: string;
  store: S3StoreConfig;
  credentials: MemoryCredentialProvider;
  cacheDir: string;
  cache: S3ReadCache;
  cached: S3Endpoint;
  plain: S3Endpoint;
}

const servers: Array<ReturnType<typeof Bun.serve>> = [];
const roots: string[] = [];
const lockedDirs: string[] = [];

afterEach(async () => {
  for (const dir of lockedDirs.splice(0)) {
    await chmod(dir, 0o755).catch(() => undefined);
  }
  for (const server of servers.splice(0)) server.stop(true);
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

function cacheConfig(
  dir: string,
  options: CacheOptions = {},
): S3ReadCacheConfig {
  return {
    dir,
    maxBytes: 64 * MIB,
    maxObjectBytes: 64 * MIB,
    admissionWindowMs: DAY_MS,
    ...options,
  };
}

function serve(config: S3ApiConfig): S3Endpoint {
  const app = new Hono();
  app.route("/v2", s3Routes(config));
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: app.fetch,
  });
  servers.push(server);
  return new S3Endpoint(
    `http://127.0.0.1:${server.port}`,
    `127.0.0.1:${server.port}`,
  );
}

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "cloud-s3-read-cache-"));
  roots.push(root);
  return root;
}

async function createHarness(options: CacheOptions = {}): Promise<Harness> {
  const root = await tempRoot();
  const store: S3StoreConfig = {
    rootPath: join(root, "objects"),
    tempPath: join(root, "temp"),
    region: REGION,
  };
  const credentials = new MemoryCredentialProvider();
  const plainConfig: S3ApiConfig = { ...store, credentials };
  await initializeS3(plainConfig);
  const cacheDir = join(root, "cache");
  const cache = new S3ReadCache(cacheConfig(cacheDir, options));
  await cache.initialize();
  return {
    root,
    store,
    credentials,
    cacheDir,
    cache,
    cached: serve({ ...plainConfig, readCache: cache }),
    plain: serve(plainConfig),
  };
}

function endpointFor(harness: Harness, cache: S3ReadCache): S3Endpoint {
  return serve({
    ...harness.store,
    credentials: harness.credentials,
    readCache: cache,
  });
}

async function waitFor(
  check: () => boolean,
  label: string,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline)
      throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(10);
  }
}

async function admit(
  endpoint: S3Endpoint,
  cache: S3ReadCache,
  bucket: string,
  key: string,
): Promise<void> {
  const before = cache.stats();
  const first = await endpoint.get(bucket, key);
  const second = await endpoint.get(bucket, key);
  expect(first.status).toBe(200);
  expect(second.status).toBe(200);
  await waitFor(
    () =>
      cache.stats().fills > before.fills &&
      cache.stats().filledBytes > before.filledBytes,
    `fill of ${bucket}/${key}`,
  );
}

async function expectNotAdmitted(
  endpoint: S3Endpoint,
  cache: S3ReadCache,
  bucket: string,
  key: string,
): Promise<void> {
  const before = cache.stats();
  await endpoint.get(bucket, key);
  await endpoint.get(bucket, key);
  await Bun.sleep(NO_FILL_SETTLE_MS);
  await endpoint.get(bucket, key);
  const after = cache.stats();
  expect(after.fills).toBe(before.fills);
  expect(after.entries).toBe(before.entries);
  expect(after.hits).toBe(before.hits);
}

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await filesUnder(path)));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

async function onlyDataFile(cacheDir: string): Promise<string> {
  const files = await filesUnder(join(cacheDir, "data"));
  expect(files).toHaveLength(1);
  const [file] = files;
  if (!file) throw new Error("no cache data file");
  return file;
}

function counters(stats: S3ReadCacheStats) {
  return {
    hits: stats.hits,
    misses: stats.misses,
    servedCache: stats.servedBytes.cache,
    servedPool: stats.servedBytes.pool,
    fills: stats.fills,
  };
}

const BUCKET = "cache-bucket";

describe("S3 routes with the read cache disabled", () => {
  it("serves PUT, GET, HEAD and ranges with the plain S3 wire contract", async () => {
    const harness = await createHarness();
    const endpoint = harness.plain;
    await endpoint.createBucket(BUCKET);
    const body = bytesOf(1000, 1);
    const etag = `"${md5Hex(body)}"`;

    const put = await endpoint.put(BUCKET, "plain.bin", body, {
      "content-type": "application/octet-stream",
    });
    expect(put.headers.etag).toBe(etag);

    const get = await endpoint.get(BUCKET, "plain.bin");
    expect(get.status).toBe(200);
    expect(get.body).toEqual(body);
    expect(get.headers.etag).toBe(etag);
    expect(get.headers["content-length"]).toBe("1000");
    expect(get.headers["content-type"]).toBe("application/octet-stream");
    expect(get.headers["accept-ranges"]).toBe("bytes");
    expect(get.headers["last-modified"]).toBeDefined();

    const head = await endpoint.head(BUCKET, "plain.bin");
    expect(head.status).toBe(200);
    expect(head.body).toHaveLength(0);
    expect(head.headers.etag).toBe(etag);
    expect(head.headers["content-length"]).toBe("1000");

    const range = await endpoint.get(BUCKET, "plain.bin", {
      range: "bytes=10-19",
    });
    expect(range.status).toBe(206);
    expect(range.headers["content-range"]).toBe("bytes 10-19/1000");
    expect(range.body).toEqual(body.slice(10, 20));
  });

  it("answers a cache-enabled server identically for misses, PUTs and HEADs", async () => {
    const harness = await createHarness();
    await harness.plain.createBucket(BUCKET);
    const body = bytesOf(4096, 2);
    const fromCached = await harness.cached.put(BUCKET, "same.bin", body, {
      "content-type": "image/png",
    });
    const fromPlain = await harness.plain.put(BUCKET, "same-plain.bin", body, {
      "content-type": "image/png",
    });
    expect(fromCached.status).toBe(fromPlain.status);
    expect(fromCached.headers.etag).toBe(fromPlain.headers.etag);

    expect(await harness.cached.get(BUCKET, "same.bin")).toEqual(
      await harness.plain.get(BUCKET, "same.bin"),
    );
    expect(await harness.cached.head(BUCKET, "same.bin")).toEqual(
      await harness.plain.head(BUCKET, "same.bin"),
    );
    expect(await harness.cached.get(BUCKET, "missing.bin")).toMatchObject({
      status: (await harness.plain.get(BUCKET, "missing.bin")).status,
    });
  });
});

describe("S3ReadCache.initialize", () => {
  it("writes VERSION 1 into a fresh directory", async () => {
    const root = await tempRoot();
    const dir = join(root, "cache");
    const cache = new S3ReadCache(cacheConfig(dir));
    await cache.initialize();
    expect((await readFile(join(dir, "VERSION"), "utf8")).trim()).toBe("1");
    expect(cache.stats().enabled).toBe(true);
    expect(cache.stats().entries).toBe(0);
    expect(cache.stats().currentBytes).toBe(0);
  });

  it("wipes leftovers in tmp/ on every start", async () => {
    const root = await tempRoot();
    const dir = join(root, "cache");
    await mkdir(join(dir, "tmp"), { recursive: true });
    await writeFile(join(dir, "VERSION"), "1");
    await writeFile(join(dir, "tmp", "half-written.part"), "partial");
    const cache = new S3ReadCache(cacheConfig(dir));
    await cache.initialize();
    expect(await filesUnder(join(dir, "tmp"))).toEqual([]);
  });

  it("wipes data/ when VERSION differs", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    await harness.cached.put(BUCKET, "versioned.bin", bytesOf(500, 3));
    await admit(harness.cached, harness.cache, BUCKET, "versioned.bin");
    expect(await filesUnder(join(harness.cacheDir, "data"))).toHaveLength(1);

    await writeFile(join(harness.cacheDir, "VERSION"), "0");
    const restarted = new S3ReadCache(cacheConfig(harness.cacheDir));
    await restarted.initialize();
    expect(restarted.stats().entries).toBe(0);
    expect(restarted.stats().currentBytes).toBe(0);
    expect(await filesUnder(join(harness.cacheDir, "data"))).toEqual([]);
    expect(
      (await readFile(join(harness.cacheDir, "VERSION"), "utf8")).trim(),
    ).toBe("1");
  });

  it("rebuilds entries and bytes from data/ so the next GET after a restart is a hit", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    const body = bytesOf(1234, 4);
    await harness.cached.put(BUCKET, "survivor.bin", body);
    await admit(harness.cached, harness.cache, BUCKET, "survivor.bin");
    const before = harness.cache.stats();
    expect(before.entries).toBe(1);
    expect(before.currentBytes).toBe(1234);

    const restarted = new S3ReadCache(cacheConfig(harness.cacheDir));
    await restarted.initialize();
    expect(restarted.stats().entries).toBe(before.entries);
    expect(restarted.stats().currentBytes).toBe(before.currentBytes);

    const endpoint = endpointFor(harness, restarted);
    const response = await endpoint.get(BUCKET, "survivor.bin");
    expect(response.body).toEqual(body);
    expect(restarted.stats().hits).toBe(1);
    expect(restarted.stats().misses).toBe(0);
  });

  it("deletes data files with unparsable names and keeps valid entries", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    await harness.cached.put(BUCKET, "kept.bin", bytesOf(700, 5));
    await admit(harness.cached, harness.cache, BUCKET, "kept.bin");
    const valid = await onlyDataFile(harness.cacheDir);
    const garbage = join(dirname(valid), "not-a-cache-entry");
    await writeFile(garbage, "junk");

    const restarted = new S3ReadCache(cacheConfig(harness.cacheDir));
    await restarted.initialize();
    expect(await filesUnder(join(harness.cacheDir, "data"))).toEqual([valid]);
    expect(restarted.stats().entries).toBe(1);
    expect(restarted.stats().currentBytes).toBe(700);
  });

  it("deletes a data file whose size differs from the size in its name", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    await harness.cached.put(BUCKET, "grown.bin", bytesOf(600, 6));
    await admit(harness.cached, harness.cache, BUCKET, "grown.bin");
    const file = await onlyDataFile(harness.cacheDir);
    await appendFile(file, new Uint8Array([1]));

    const restarted = new S3ReadCache(cacheConfig(harness.cacheDir));
    await restarted.initialize();
    expect(restarted.stats().entries).toBe(0);
    expect(restarted.stats().currentBytes).toBe(0);
    expect(await filesUnder(join(harness.cacheDir, "data"))).toEqual([]);
  });

  it("evicts the oldest files by mtime down to 80% when the rebuilt index is over budget", async () => {
    const harness = await createHarness({ maxBytes: 1000 });
    await harness.cached.createBucket(BUCKET);
    const keys = ["a.bin", "b.bin", "c.bin"];
    const files = new Map<string, string>();
    for (const [index, key] of keys.entries()) {
      await harness.cached.put(BUCKET, key, bytesOf(300, 10 + index));
      const known = new Set(await filesUnder(join(harness.cacheDir, "data")));
      await admit(harness.cached, harness.cache, BUCKET, key);
      const added = (await filesUnder(join(harness.cacheDir, "data"))).filter(
        (file) => !known.has(file),
      );
      expect(added).toHaveLength(1);
      const [file] = added;
      if (!file) throw new Error("fill wrote no file");
      files.set(key, file);
    }
    expect(harness.cache.stats().currentBytes).toBe(900);

    const now = Date.now() / 1000;
    const ages: Record<string, number> = {
      "a.bin": 1000,
      "b.bin": 3000,
      "c.bin": 2000,
    };
    for (const [key, file] of files) {
      const at = now - (ages[key] ?? 0);
      await utimes(file, at, at);
    }

    const restarted = new S3ReadCache(
      cacheConfig(harness.cacheDir, { maxBytes: 500 }),
    );
    await restarted.initialize();
    const stats = restarted.stats();
    expect(stats.currentBytes).toBe(300);
    expect(stats.entries).toBe(1);
    expect(stats.evictions).toBe(2);
    expect(stats.evictedBytes).toBe(600);
    expect(await filesUnder(join(harness.cacheDir, "data"))).toEqual([
      files.get("a.bin") ?? "",
    ]);

    const endpoint = endpointFor(harness, restarted);
    await endpoint.get(BUCKET, "a.bin");
    expect(restarted.stats().hits).toBe(1);
  });

  it("never throws and disables itself when the directory cannot be prepared", async () => {
    const root = await tempRoot();
    const blocker = join(root, "a-file");
    await writeFile(blocker, "not a directory");
    const cache = new S3ReadCache(cacheConfig(join(blocker, "cache")));
    await cache.initialize();
    expect(cache.stats().enabled).toBe(false);
    expect(cache.stats().errors.init).toBe(1);
  });

  it("serves every request from the pool once disabled by a failed init", async () => {
    const harness = await createHarness();
    await harness.plain.createBucket(BUCKET);
    const body = bytesOf(800, 7);
    await harness.plain.put(BUCKET, "pool-only.bin", body);
    const blocker = join(harness.root, "a-file");
    await writeFile(blocker, "not a directory");
    const broken = new S3ReadCache(cacheConfig(join(blocker, "cache")));
    await broken.initialize();
    const endpoint = endpointFor(harness, broken);

    const expected = await harness.plain.get(BUCKET, "pool-only.bin");
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(await endpoint.get(BUCKET, "pool-only.bin")).toEqual(expected);
      await Bun.sleep(NO_FILL_SETTLE_MS / 3);
    }
    expect(broken.stats().hits).toBe(0);
    expect(broken.stats().fills).toBe(0);
    expect(broken.stats().entries).toBe(0);
  });
});

describe("read cache admission", () => {
  it("serves the first two whole GETs from the pool and the third from the cache", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    const body = bytesOf(2048, 8);
    await harness.cached.put(BUCKET, "hot.bin", body, {
      "content-type": "application/pdf",
    });

    const first = await harness.cached.get(BUCKET, "hot.bin");
    expect(first.body).toEqual(body);
    expect(counters(harness.cache.stats())).toMatchObject({
      hits: 0,
      misses: 1,
    });
    await Bun.sleep(NO_FILL_SETTLE_MS);
    expect(harness.cache.stats().fills).toBe(0);

    const second = await harness.cached.get(BUCKET, "hot.bin");
    expect(second.body).toEqual(body);
    expect(counters(harness.cache.stats())).toMatchObject({
      hits: 0,
      misses: 2,
    });
    await waitFor(() => harness.cache.stats().fills === 1, "fill");
    expect(harness.cache.stats().filledBytes).toBe(2048);
    expect(harness.cache.stats().entries).toBe(1);
    expect(harness.cache.stats().currentBytes).toBe(2048);

    const third = await harness.cached.get(BUCKET, "hot.bin");
    expect(counters(harness.cache.stats())).toMatchObject({
      hits: 1,
      misses: 2,
    });
    expect(third.status).toBe(200);
    expect(third.body).toEqual(body);
  });

  it("answers a whole-object hit with the same status and headers as the pool", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    await harness.cached.put(BUCKET, "same-wire.bin", bytesOf(2048, 31), {
      "content-type": "application/pdf",
    });
    await admit(harness.cached, harness.cache, BUCKET, "same-wire.bin");
    const hitsBefore = harness.cache.stats().hits;

    const hit = await harness.cached.get(BUCKET, "same-wire.bin");
    expect(harness.cache.stats().hits).toBe(hitsBefore + 1);
    expect(hit).toEqual(await harness.plain.get(BUCKET, "same-wire.bin"));
  });

  it("does not admit on a second GET outside the admission window", async () => {
    const harness = await createHarness({ admissionWindowMs: 600 });
    await harness.cached.createBucket(BUCKET);
    await harness.cached.put(BUCKET, "cold.bin", bytesOf(300, 9));

    await harness.cached.get(BUCKET, "cold.bin");
    await Bun.sleep(900);
    await harness.cached.get(BUCKET, "cold.bin");
    await Bun.sleep(200);
    expect(harness.cache.stats().fills).toBe(0);
    expect(harness.cache.stats().entries).toBe(0);

    await harness.cached.get(BUCKET, "cold.bin");
    await waitFor(() => harness.cache.stats().fills === 1, "fill");
  });

  it("does not count ranged GETs that precede the first whole GET", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    await harness.cached.put(BUCKET, "ranged.bin", bytesOf(500, 11));

    await harness.cached.get(BUCKET, "ranged.bin", { range: "bytes=0-9" });
    await harness.cached.get(BUCKET, "ranged.bin", { range: "bytes=10-19" });
    await harness.cached.get(BUCKET, "ranged.bin");
    await Bun.sleep(NO_FILL_SETTLE_MS);
    expect(harness.cache.stats().fills).toBe(0);
    expect(harness.cache.stats().entries).toBe(0);

    await harness.cached.get(BUCKET, "ranged.bin");
    await waitFor(() => harness.cache.stats().fills === 1, "fill");
  });

  it("does not fill on ranged GETs that follow a whole GET", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    await harness.cached.put(BUCKET, "ranged-after.bin", bytesOf(500, 12));

    await harness.cached.get(BUCKET, "ranged-after.bin");
    await harness.cached.get(BUCKET, "ranged-after.bin", {
      range: "bytes=0-9",
    });
    await harness.cached.get(BUCKET, "ranged-after.bin", {
      range: "bytes=-5",
    });
    await Bun.sleep(NO_FILL_SETTLE_MS);
    expect(harness.cache.stats().fills).toBe(0);
    expect(harness.cache.stats().entries).toBe(0);

    await harness.cached.get(BUCKET, "ranged-after.bin");
    await waitFor(() => harness.cache.stats().fills === 1, "fill");
  });

  it("never admits an empty object", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    await harness.cached.put(BUCKET, "empty.bin", new Uint8Array());
    await expectNotAdmitted(harness.cached, harness.cache, BUCKET, "empty.bin");
  });

  it("admits an object exactly maxObjectBytes long", async () => {
    const harness = await createHarness({ maxObjectBytes: 100 });
    await harness.cached.createBucket(BUCKET);
    await harness.cached.put(BUCKET, "at-limit.bin", bytesOf(100, 13));
    await admit(harness.cached, harness.cache, BUCKET, "at-limit.bin");
    expect(harness.cache.stats().currentBytes).toBe(100);
  });

  it("never admits an object one byte over maxObjectBytes", async () => {
    const harness = await createHarness({ maxObjectBytes: 100 });
    await harness.cached.createBucket(BUCKET);
    await harness.cached.put(BUCKET, "over-limit.bin", bytesOf(101, 14));
    await expectNotAdmitted(
      harness.cached,
      harness.cache,
      BUCKET,
      "over-limit.bin",
    );
  });

  it("admits an object exactly 80% of maxBytes long", async () => {
    const harness = await createHarness({ maxBytes: 1000 });
    await harness.cached.createBucket(BUCKET);
    await harness.cached.put(BUCKET, "eighty.bin", bytesOf(800, 15));
    await admit(harness.cached, harness.cache, BUCKET, "eighty.bin");
    expect(harness.cache.stats().currentBytes).toBe(800);
  });

  it("never admits an object one byte over 80% of maxBytes", async () => {
    const harness = await createHarness({ maxBytes: 1000 });
    await harness.cached.createBucket(BUCKET);
    await harness.cached.put(BUCKET, "eighty-one.bin", bytesOf(801, 16));
    await expectNotAdmitted(
      harness.cached,
      harness.cache,
      BUCKET,
      "eighty-one.bin",
    );
  });

  it("admits a multipart object whose etag carries a part count", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    const first = bytesOf(5 * MIB, 17);
    const last = bytesOf(200, 18);
    expect(
      await harness.cached.multipartUpload(BUCKET, "multi.bin", [first, last]),
    ).toBe(200);
    const head = await harness.cached.head(BUCKET, "multi.bin");
    expect(head.headers.etag).toMatch(/^"[0-9a-f]{32}-2"$/);

    await admit(harness.cached, harness.cache, BUCKET, "multi.bin");
    const hit = await harness.cached.get(BUCKET, "multi.bin");
    expect(harness.cache.stats().hits).toBe(1);
    const expected = new Uint8Array(5 * MIB + 200);
    expected.set(first, 0);
    expected.set(last, 5 * MIB);
    expect(hit.body).toEqual(expected);
  }, 20_000);

  it("caches objects in any bucket under nested keys with spaces", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket("other-bucket");
    const key = "deep/er/path with spaces/file.txt";
    const body = text("nested object body");
    await harness.cached.put("other-bucket", key, body);
    await admit(harness.cached, harness.cache, "other-bucket", key);
    const hit = await harness.cached.get("other-bucket", key);
    expect(hit.body).toEqual(body);
    expect(harness.cache.stats().hits).toBe(1);
  });
});

describe("read cache fill integrity", () => {
  it("does not publish bytes whose md5 differs from the etag", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    const body = bytesOf(512, 19);
    await harness.cached.put(BUCKET, "rotten.bin", body);
    const poolFiles: string[] = [];
    for (const file of await filesUnder(harness.store.rootPath)) {
      const content = new Uint8Array(await readFile(file));
      if (content.length === body.length && md5Hex(content) === md5Hex(body)) {
        poolFiles.push(file);
      }
    }
    expect(poolFiles).toHaveLength(1);
    const corrupted = body.map((byte) => byte ^ 0xff);
    await writeFile(poolFiles[0] ?? "", corrupted);

    await expectNotAdmitted(
      harness.cached,
      harness.cache,
      BUCKET,
      "rotten.bin",
    );
    expect(await filesUnder(join(harness.cacheDir, "data"))).toEqual([]);
  });

  it("serves the request and counts a fill error when tmp/ is unwritable", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    const body = bytesOf(400, 20);
    await harness.cached.put(BUCKET, "locked.bin", body);
    const tmp = join(harness.cacheDir, "tmp");
    expect((await stat(tmp)).isDirectory()).toBe(true);
    lockedDirs.push(tmp);
    await chmod(tmp, 0o500);

    expect((await harness.cached.get(BUCKET, "locked.bin")).body).toEqual(body);
    const second = await harness.cached.get(BUCKET, "locked.bin");
    expect(second.status).toBe(200);
    expect(second.body).toEqual(body);
    await waitFor(() => harness.cache.stats().errors.fill >= 1, "fill error");
    expect(harness.cache.stats().entries).toBe(0);
    expect(harness.cache.stats().fills).toBe(0);
    expect((await harness.cached.get(BUCKET, "locked.bin")).body).toEqual(body);
  });

  it("stores one entry when many admitting GETs race", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    const body = bytesOf(3000, 21);
    await harness.cached.put(BUCKET, "raced.bin", body);
    await harness.cached.get(BUCKET, "raced.bin");
    const responses = await Promise.all(
      Array.from({ length: 8 }, () => harness.cached.get(BUCKET, "raced.bin")),
    );
    for (const response of responses) expect(response.body).toEqual(body);
    await waitFor(() => harness.cache.stats().entries >= 1, "fill");
    await Bun.sleep(NO_FILL_SETTLE_MS);
    expect(harness.cache.stats().entries).toBe(1);
    expect(harness.cache.stats().currentBytes).toBe(3000);
    expect(await filesUnder(join(harness.cacheDir, "data"))).toHaveLength(1);
  });
});

describe("read cache hits", () => {
  it("drops an entry whose file size changed, counts a verify error and serves the pool", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    const body = bytesOf(900, 22);
    await harness.cached.put(BUCKET, "tampered.bin", body);
    await admit(harness.cached, harness.cache, BUCKET, "tampered.bin");
    await appendFile(await onlyDataFile(harness.cacheDir), new Uint8Array([9]));
    const hitsBefore = harness.cache.stats().hits;

    const response = await harness.cached.get(BUCKET, "tampered.bin");
    expect(response.status).toBe(200);
    expect(response.body).toEqual(body);
    expect(harness.cache.stats().errors.verify).toBe(1);
    expect(harness.cache.stats().hits).toBe(hitsBefore);
    expect(harness.cache.stats().entries).toBe(0);
    expect(harness.cache.stats().currentBytes).toBe(0);
  });

  it("drops an entry whose file vanished without counting an error", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    const body = bytesOf(900, 23);
    await harness.cached.put(BUCKET, "vanished.bin", body);
    await admit(harness.cached, harness.cache, BUCKET, "vanished.bin");
    await rm(await onlyDataFile(harness.cacheDir));

    const response = await harness.cached.get(BUCKET, "vanished.bin");
    expect(response.status).toBe(200);
    expect(response.body).toEqual(body);
    const stats = harness.cache.stats();
    expect(stats.errors).toEqual({
      init: 0,
      fill: 0,
      verify: 0,
      read: 0,
      evict: 0,
    });
    expect(stats.hits).toBe(0);
    expect(stats.entries).toBe(0);
    expect(stats.currentBytes).toBe(0);
  });
});

describe("read cache invalidation", () => {
  it("drops the cached object when a PUT overwrites it", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    await harness.cached.put(BUCKET, "doc.txt", text("version one"));
    await admit(harness.cached, harness.cache, BUCKET, "doc.txt");
    expect(harness.cache.stats().entries).toBe(1);

    await harness.cached.put(BUCKET, "doc.txt", text("version two!"));
    expect(harness.cache.stats().entries).toBe(0);
    expect(harness.cache.stats().currentBytes).toBe(0);
    const hitsBefore = harness.cache.stats().hits;
    expect((await harness.cached.get(BUCKET, "doc.txt")).body).toEqual(
      text("version two!"),
    );
    expect(harness.cache.stats().hits).toBe(hitsBefore);
  });

  it("drops the cached object when a PUT rewrites identical bytes", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    const body = text("same bytes twice");
    await harness.cached.put(BUCKET, "same.txt", body);
    await admit(harness.cached, harness.cache, BUCKET, "same.txt");
    expect(harness.cache.stats().entries).toBe(1);

    await harness.cached.put(BUCKET, "same.txt", body);
    expect(harness.cache.stats().entries).toBe(0);
    expect(harness.cache.stats().currentBytes).toBe(0);
  });

  it("drops the cached object on DELETE and the next GET is 404", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    await harness.cached.put(BUCKET, "gone.txt", text("soon gone"));
    await admit(harness.cached, harness.cache, BUCKET, "gone.txt");

    expect(await harness.cached.deleteObject(BUCKET, "gone.txt")).toBe(204);
    expect(harness.cache.stats().entries).toBe(0);
    expect(harness.cache.stats().currentBytes).toBe(0);
    expect((await harness.cached.get(BUCKET, "gone.txt")).status).toBe(404);
  });

  it("drops every key named in DeleteObjects", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    for (const key of ["one.txt", "two.txt"]) {
      await harness.cached.put(BUCKET, key, text(`body of ${key}`));
      await admit(harness.cached, harness.cache, BUCKET, key);
    }
    expect(harness.cache.stats().entries).toBe(2);

    expect(
      await harness.cached.deleteObjects(BUCKET, ["one.txt", "two.txt"]),
    ).toBe(200);
    expect(harness.cache.stats().entries).toBe(0);
    expect(harness.cache.stats().currentBytes).toBe(0);
    expect((await harness.cached.get(BUCKET, "one.txt")).status).toBe(404);
    expect((await harness.cached.get(BUCKET, "two.txt")).status).toBe(404);
  });

  it("drops the CopyObject target and serves the copied bytes", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    await harness.cached.put(BUCKET, "target.txt", text("old target"));
    await admit(harness.cached, harness.cache, BUCKET, "target.txt");
    await harness.cached.put(BUCKET, "source.txt", text("fresh source bytes"));

    expect(
      await harness.cached.copyObject(BUCKET, "source.txt", "target.txt"),
    ).toBe(200);
    expect(harness.cache.stats().entries).toBe(0);
    const hitsBefore = harness.cache.stats().hits;
    expect((await harness.cached.get(BUCKET, "target.txt")).body).toEqual(
      text("fresh source bytes"),
    );
    expect(harness.cache.stats().hits).toBe(hitsBefore);
  });

  it("drops the cached object when a multipart upload completes over it", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    await harness.cached.put(BUCKET, "assembled.bin", bytesOf(256, 24));
    await admit(harness.cached, harness.cache, BUCKET, "assembled.bin");

    const replacement = bytesOf(150, 25);
    expect(
      await harness.cached.multipartUpload(BUCKET, "assembled.bin", [
        replacement,
      ]),
    ).toBe(200);
    expect(harness.cache.stats().entries).toBe(0);
    expect((await harness.cached.get(BUCKET, "assembled.bin")).body).toEqual(
      replacement,
    );
  });
});

describe("ranged GETs on a cached object", () => {
  const alphabet = text("abcdefghijklmnopqrstuvwxyz");
  const cases: Array<{ range: string; contentRange: string; body: string }> = [
    { range: "bytes=2-5", contentRange: "bytes 2-5/26", body: "cdef" },
    { range: "bytes=-3", contentRange: "bytes 23-25/26", body: "xyz" },
    { range: "bytes=20-", contentRange: "bytes 20-25/26", body: "uvwxyz" },
  ];

  for (const testCase of cases) {
    it(`serves ${testCase.range} from the cache with the uncached status and headers`, async () => {
      const harness = await createHarness();
      await harness.cached.createBucket(BUCKET);
      await harness.cached.put(BUCKET, "alphabet.txt", alphabet, {
        "content-type": "text/plain",
      });
      await admit(harness.cached, harness.cache, BUCKET, "alphabet.txt");
      const before = harness.cache.stats();

      const cached = await harness.cached.get(BUCKET, "alphabet.txt", {
        range: testCase.range,
      });
      const after = harness.cache.stats();
      const uncached = await harness.plain.get(BUCKET, "alphabet.txt", {
        range: testCase.range,
      });
      expect(cached).toEqual(uncached);
      expect(cached.status).toBe(206);
      expect(cached.headers["content-range"]).toBe(testCase.contentRange);
      expect(cached.headers["content-length"]).toBe(
        String(testCase.body.length),
      );
      expect(new TextDecoder().decode(cached.body)).toBe(testCase.body);
      expect(after.hits).toBe(before.hits + 1);
      expect(after.servedBytes.cache).toBe(
        before.servedBytes.cache + testCase.body.length,
      );
      expect(after.servedBytes.pool).toBe(before.servedBytes.pool);
    });
  }

  it("answers an unsatisfiable range on a cached object exactly as uncached", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    await harness.cached.put(BUCKET, "alphabet.txt", alphabet);
    await admit(harness.cached, harness.cache, BUCKET, "alphabet.txt");

    for (const range of ["bytes=26-", "bytes=40-50"]) {
      const cached = await harness.cached.get(BUCKET, "alphabet.txt", {
        range,
      });
      const uncached = await harness.plain.get(BUCKET, "alphabet.txt", {
        range,
      });
      expect(uncached.status).toBe(416);
      expect(cached).toEqual(uncached);
    }
  });
});

describe("read cache counters", () => {
  it("tallies served bytes by tier using each 200/206 GET's Content-Length", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    await harness.cached.put(BUCKET, "tally.bin", bytesOf(100, 27));

    await harness.cached.get(BUCKET, "tally.bin");
    expect(harness.cache.stats().servedBytes).toEqual({ cache: 0, pool: 100 });
    await harness.cached.get(BUCKET, "tally.bin", { range: "bytes=0-9" });
    expect(harness.cache.stats().servedBytes).toEqual({ cache: 0, pool: 110 });
    await harness.cached.get(BUCKET, "tally.bin");
    expect(harness.cache.stats().servedBytes).toEqual({ cache: 0, pool: 210 });
    await waitFor(() => harness.cache.stats().fills === 1, "fill");
    await harness.cached.get(BUCKET, "tally.bin");
    expect(harness.cache.stats().servedBytes).toEqual({
      cache: 100,
      pool: 210,
    });
    await harness.cached.get(BUCKET, "tally.bin", { range: "bytes=-25" });
    expect(harness.cache.stats().servedBytes).toEqual({
      cache: 125,
      pool: 210,
    });
  });

  it("leaves counters alone for HEAD on cached and uncached objects", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    await harness.cached.put(BUCKET, "cached.bin", bytesOf(200, 28));
    await harness.cached.put(BUCKET, "uncached.bin", bytesOf(200, 29));
    await admit(harness.cached, harness.cache, BUCKET, "cached.bin");
    const before = counters(harness.cache.stats());

    expect((await harness.cached.head(BUCKET, "cached.bin")).status).toBe(200);
    expect((await harness.cached.head(BUCKET, "uncached.bin")).status).toBe(
      200,
    );
    expect(counters(harness.cache.stats())).toEqual(before);
  });

  it("leaves counters alone for 304 and 412 answers", async () => {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    const body = bytesOf(200, 30);
    const etag = `"${md5Hex(body)}"`;
    await harness.cached.put(BUCKET, "cond.bin", body);
    await harness.cached.put(BUCKET, "cond-uncached.bin", body);
    await admit(harness.cached, harness.cache, BUCKET, "cond.bin");
    const before = counters(harness.cache.stats());

    for (const key of ["cond.bin", "cond-uncached.bin"]) {
      const notModified = await harness.cached.get(BUCKET, key, {
        "if-none-match": etag,
      });
      expect(notModified.status).toBe(304);
      const failed = await harness.cached.get(BUCKET, key, {
        "if-match": `"${"0".repeat(32)}"`,
      });
      expect(failed.status).toBe(412);
    }
    expect(counters(harness.cache.stats())).toEqual(before);
  });
});

describe("read cache eviction", () => {
  it("evicts least recently used entries down to 80% once over maxBytes", async () => {
    const harness = await createHarness({ maxBytes: 1000 });
    await harness.cached.createBucket(BUCKET);
    for (const [index, key] of ["a", "b", "c", "d"].entries()) {
      await harness.cached.put(BUCKET, key, bytesOf(300, 40 + index));
    }
    await admit(harness.cached, harness.cache, BUCKET, "a");
    await admit(harness.cached, harness.cache, BUCKET, "b");
    await admit(harness.cached, harness.cache, BUCKET, "c");
    expect(harness.cache.stats().currentBytes).toBe(900);
    expect(harness.cache.stats().evictions).toBe(0);

    await harness.cached.get(BUCKET, "a");
    expect(harness.cache.stats().hits).toBe(1);

    await admit(harness.cached, harness.cache, BUCKET, "d");
    await waitFor(() => harness.cache.stats().evictions >= 2, "evictions");
    const stats = harness.cache.stats();
    expect(stats.evictions).toBe(2);
    expect(stats.evictedBytes).toBe(600);
    expect(stats.currentBytes).toBe(600);
    expect(stats.entries).toBe(2);

    const hitsBefore = stats.hits;
    await harness.cached.get(BUCKET, "b");
    await harness.cached.get(BUCKET, "c");
    expect(harness.cache.stats().hits).toBe(hitsBefore);
    await harness.cached.get(BUCKET, "a");
    await harness.cached.get(BUCKET, "d");
    expect(harness.cache.stats().hits).toBe(hitsBefore + 2);
  }, 20_000);
});

describe("presigned Cache-Control", () => {
  const stored = "public, max-age=31536000, immutable";

  async function seeded(): Promise<Harness> {
    const harness = await createHarness();
    await harness.cached.createBucket(BUCKET);
    await harness.cached.put(BUCKET, "asset.css", text("body{}"), {
      "cache-control": stored,
    });
    await harness.cached.put(BUCKET, "plain.css", text("p{}"));
    return harness;
  }

  for (const label of ["enabled", "disabled"] as const) {
    describe(`with the cache ${label}`, () => {
      const endpointOf = (harness: Harness): S3Endpoint =>
        label === "enabled" ? harness.cached : harness.plain;

      it("keeps the stored Cache-Control on header-signed GET and HEAD", async () => {
        const harness = await seeded();
        const endpoint = endpointOf(harness);
        expect(
          (await endpoint.get(BUCKET, "asset.css")).headers["cache-control"],
        ).toBe(stored);
        expect(
          (await endpoint.head(BUCKET, "asset.css")).headers["cache-control"],
        ).toBe(stored);
        expect(
          (await endpoint.get(BUCKET, "plain.css")).headers["cache-control"],
        ).not.toBe(PRESIGNED_CACHE_CONTROL);
      });

      it("sends private, no-store on presigned GET and HEAD", async () => {
        const harness = await seeded();
        const endpoint = endpointOf(harness);
        const path = objectPath(BUCKET, "asset.css");
        const get = await endpoint.presigned("GET", path);
        expect(get.status).toBe(200);
        expect(await get.text()).toBe("body{}");
        expect(get.headers.get("cache-control")).toBe(PRESIGNED_CACHE_CONTROL);
        const head = await endpoint.presigned("HEAD", path);
        expect(head.status).toBe(200);
        expect(head.headers.get("cache-control")).toBe(PRESIGNED_CACHE_CONTROL);
        const unstored = await endpoint.presigned(
          "GET",
          objectPath(BUCKET, "plain.css"),
        );
        await unstored.arrayBuffer();
        expect(unstored.headers.get("cache-control")).toBe(
          PRESIGNED_CACHE_CONTROL,
        );
      });

      it("lets a non-empty response-cache-control win on a presigned URL", async () => {
        const harness = await seeded();
        const endpoint = endpointOf(harness);
        const path = objectPath(BUCKET, "asset.css");
        const get = await endpoint.presigned("GET", path, [
          ["response-cache-control", "max-age=60"],
        ]);
        await get.arrayBuffer();
        expect(get.headers.get("cache-control")).toBe("max-age=60");
        const head = await endpoint.presigned("HEAD", path, [
          ["response-cache-control", "max-age=60"],
        ]);
        expect(head.headers.get("cache-control")).toBe("max-age=60");
      });

      it("ignores an empty response-cache-control on a presigned URL", async () => {
        const harness = await seeded();
        const endpoint = endpointOf(harness);
        const get = await endpoint.presigned(
          "GET",
          objectPath(BUCKET, "asset.css"),
          [["response-cache-control", ""]],
        );
        await get.arrayBuffer();
        expect(get.headers.get("cache-control")).toBe(PRESIGNED_CACHE_CONTROL);
      });
    });
  }

  it("sends private, no-store on a presigned GET served from the cache", async () => {
    const harness = await seeded();
    await admit(harness.cached, harness.cache, BUCKET, "asset.css");
    const hitsBefore = harness.cache.stats().hits;
    const get = await harness.cached.presigned(
      "GET",
      objectPath(BUCKET, "asset.css"),
    );
    expect(await get.text()).toBe("body{}");
    expect(harness.cache.stats().hits).toBe(hitsBefore + 1);
    expect(get.headers.get("cache-control")).toBe(PRESIGNED_CACHE_CONTROL);
    const headerSigned = await harness.cached.get(BUCKET, "asset.css");
    expect(headerSigned.headers["cache-control"]).toBe(stored);
  });
});

describe("renderS3ReadCacheMetrics", () => {
  interface Parsed {
    types: Map<string, string>;
    samples: Map<string, number>;
  }

  function parse(lines: string[]): Parsed {
    const types = new Map<string, string>();
    const samples = new Map<string, number>();
    for (const line of lines.join("\n").split("\n")) {
      if (line.trim() === "") continue;
      const type = /^# TYPE (\S+) (\S+)$/.exec(line);
      if (type?.[1] && type[2]) {
        types.set(type[1], type[2]);
        continue;
      }
      if (line.startsWith("#")) continue;
      const sample = /^([a-zA-Z_:][a-zA-Z0-9_:]*(?:\{[^}]*\})?)\s+(\S+)$/.exec(
        line,
      );
      if (!sample?.[1] || sample[2] === undefined) {
        throw new Error(`not a Prometheus sample line: ${line}`);
      }
      samples.set(sample[1], Number(sample[2]));
    }
    return { types, samples };
  }

  const families: Array<[string, "counter" | "gauge"]> = [
    ["s3_read_cache_enabled", "gauge"],
    ["s3_read_cache_hits_total", "counter"],
    ["s3_read_cache_misses_total", "counter"],
    ["s3_read_cache_served_bytes_total", "counter"],
    ["s3_read_cache_fills_total", "counter"],
    ["s3_read_cache_filled_bytes_total", "counter"],
    ["s3_read_cache_evictions_total", "counter"],
    ["s3_read_cache_evicted_bytes_total", "counter"],
    ["s3_read_cache_errors_total", "counter"],
    ["s3_read_cache_bytes", "gauge"],
    ["s3_read_cache_entries", "gauge"],
    ["s3_read_cache_max_bytes", "gauge"],
  ];

  it("declares a TYPE for every series family", async () => {
    const root = await tempRoot();
    const cache = new S3ReadCache(cacheConfig(join(root, "cache")));
    await cache.initialize();
    const { types } = parse(renderS3ReadCacheMetrics(cache));
    for (const [family, type] of families) {
      expect({ family, type: types.get(family) }).toEqual({ family, type });
    }
  });

  it("reports the activity of a miss, an admission and a hit", async () => {
    const harness = await createHarness({ maxBytes: 5000 });
    await harness.cached.createBucket(BUCKET);
    await harness.cached.put(BUCKET, "metric.bin", bytesOf(250, 50));
    await admit(harness.cached, harness.cache, BUCKET, "metric.bin");
    await harness.cached.get(BUCKET, "metric.bin");

    const { samples } = parse(renderS3ReadCacheMetrics(harness.cache));
    const expected: Record<string, number> = {
      s3_read_cache_enabled: 1,
      s3_read_cache_hits_total: 1,
      s3_read_cache_misses_total: 2,
      's3_read_cache_served_bytes_total{tier="cache"}': 250,
      's3_read_cache_served_bytes_total{tier="pool"}': 500,
      s3_read_cache_fills_total: 1,
      s3_read_cache_filled_bytes_total: 250,
      s3_read_cache_evictions_total: 0,
      s3_read_cache_evicted_bytes_total: 0,
      's3_read_cache_errors_total{operation="init"}': 0,
      's3_read_cache_errors_total{operation="fill"}': 0,
      's3_read_cache_errors_total{operation="verify"}': 0,
      's3_read_cache_errors_total{operation="read"}': 0,
      's3_read_cache_errors_total{operation="evict"}': 0,
      s3_read_cache_bytes: 250,
      s3_read_cache_entries: 1,
      s3_read_cache_max_bytes: 5000,
    };
    for (const [series, value] of Object.entries(expected)) {
      expect({ series, value: samples.get(series) }).toEqual({ series, value });
    }
  });

  it("reports a cache that failed to initialize as disabled with one init error", async () => {
    const root = await tempRoot();
    const blocker = join(root, "a-file");
    await writeFile(blocker, "not a directory");
    const cache = new S3ReadCache(cacheConfig(join(blocker, "cache")));
    await cache.initialize();
    const { samples } = parse(renderS3ReadCacheMetrics(cache));
    expect(samples.get("s3_read_cache_enabled")).toBe(0);
    expect(samples.get('s3_read_cache_errors_total{operation="init"}')).toBe(1);
  });

  it("counts evictions and evicted bytes", async () => {
    const harness = await createHarness({ maxBytes: 1000 });
    await harness.cached.createBucket(BUCKET);
    for (const [index, key] of ["e1", "e2", "e3", "e4"].entries()) {
      await harness.cached.put(BUCKET, key, bytesOf(300, 60 + index));
      await admit(harness.cached, harness.cache, BUCKET, key);
    }
    await waitFor(() => harness.cache.stats().evictions >= 2, "evictions");
    const { samples } = parse(renderS3ReadCacheMetrics(harness.cache));
    expect(samples.get("s3_read_cache_evictions_total")).toBe(2);
    expect(samples.get("s3_read_cache_evicted_bytes_total")).toBe(600);
    expect(samples.get("s3_read_cache_bytes")).toBe(600);
    expect(samples.get("s3_read_cache_entries")).toBe(2);
  }, 20_000);
});
