import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import {
  httpBackend,
  type Proxy,
  platformBackend,
  proxyOf,
  TofuSandbox,
} from "./fake-tofu";
import { groupFixture } from "./fixtures";
import {
  apiError,
  CI_CLIENT_SECRET,
  FakeApi,
  json,
  jwtExpiringIn,
  login,
  only,
  PREFIX,
  TokenCommand,
} from "./harness";
import { accepts } from "./raw-http";

setDefaultTimeout(40_000);

const GROUP = `${PREFIX}/resourceGroups/shop`;
const STATE = `${PREFIX}/tfstate/shop`;
const MIB = 1024 * 1024;
const BODY_LIMIT = 65 * MIB;

let api: FakeApi;
let tofu: TofuSandbox;

beforeAll(() => {
  api = new FakeApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  api.reset();
  api.addGroup(groupFixture("shop"));
  tofu = await TofuSandbox.create();
});
afterEach(async () => {
  await tofu.dispose();
});

function latestToken(): string {
  const token = api.issuedAccess.at(-1);
  if (token === undefined) throw new Error("no access token issued");
  return token;
}

function basic(user: string, password: string): string {
  return `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
}

async function signIn(expiresIn: number): Promise<void> {
  api.sessionExpiresIn = expiresIn;
  const run = await login(tofu.sandbox, api);
  expect(run.result.exitCode).toBe(0);
  api.requests = [];
  api.tokenRequests = [];
}

describe("proxy: who may use it", () => {
  test("Bearer <secret> and Basic dz:<secret> are accepted", async () => {
    await tofu.withProxy(api, async (proxy) => {
      for (const authorization of [
        `Bearer ${proxy.secret}`,
        basic("dz", proxy.secret),
      ]) {
        const response = await proxy.raw({
          target: GROUP,
          headers: { Authorization: authorization },
        });
        expect(response.status).toBe(200);
        expect(JSON.parse(response.text)).toEqual(groupFixture("shop"));
      }
    });
  });

  test("any other credential is a 401 that never reaches the API", async () => {
    await tofu.withProxy(api, async (proxy) => {
      const { secret } = proxy;
      const before = api.requests.length;
      const altered = `${secret.slice(0, -1)}${secret.endsWith("A") ? "B" : "A"}`;
      const refused: Record<string, Record<string, string>> = {
        none: {},
        "empty bearer": { Authorization: "Bearer " },
        "wrong bearer": { Authorization: "Bearer wrong" },
        "altered bearer": { Authorization: `Bearer ${altered}` },
        "truncated bearer": { Authorization: `Bearer ${secret.slice(0, -1)}` },
        "extended bearer": { Authorization: `Bearer ${secret}x` },
        "a real access token": { Authorization: `Bearer ${latestToken()}` },
        "no scheme": { Authorization: secret },
        "wrong basic password": { Authorization: basic("dz", "wrong") },
        "wrong basic user": { Authorization: basic("admin", secret) },
        "empty basic user": { Authorization: basic("", secret) },
        "swapped basic": { Authorization: basic(secret, "dz") },
        "malformed basic": { Authorization: "Basic %%%" },
        "another header": { "X-Token": secret },
      };
      const statuses: Record<string, number> = {};
      for (const [name, headers] of Object.entries(refused)) {
        statuses[name] = (await proxy.raw({ target: GROUP, headers })).status;
      }
      expect(statuses).toEqual(
        Object.fromEntries(Object.keys(refused).map((name) => [name, 401])),
      );
      expect(api.requests).toHaveLength(before);
    });
  });
});

describe("proxy: what it forwards", () => {
  test("the access token replaces the secret, which never reaches the API", async () => {
    await tofu.withProxy(api, async (proxy) => {
      await proxy.send({ target: GROUP });
      await proxy.raw({
        target: GROUP,
        headers: { Authorization: basic("dz", proxy.secret) },
      });
      const requests = api.platform("GET", "/resourceGroups/shop");
      expect(requests).toHaveLength(2);
      for (const request of requests) {
        expect(request.headers.get("authorization")).toBe(
          `Bearer ${latestToken()}`,
        );
        const sent = [...request.headers].flat().join("\n");
        expect(sent).not.toContain(proxy.secret);
      }
    });
  });

  test("method, path, query, headers and body arrive unchanged", async () => {
    await tofu.withProxy(api, async (proxy) => {
      const target = `${PREFIX}/things/a%20b/x%3Ay/caf%C3%A9?ID=a%2Fb&x=1&x=2&dots=..%2F..&empty=`;
      const body = '{"name":"caf\u00e9","n":1}\n';
      for (const method of [
        "GET",
        "POST",
        "PUT",
        "PATCH",
        "DELETE",
        "LOCK",
        "UNLOCK",
      ]) {
        api.requests = [];
        await proxy.send({
          method,
          target,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "If-Match": 'W/"3"',
            "X-Request-Id": "req-1",
          },
          ...(method === "GET" ? {} : { body }),
        });
        const seen = only(api.requests);
        expect({
          method: seen.method,
          target: seen.target,
          body: seen.body,
          type: seen.headers.get("content-type"),
          ifMatch: seen.headers.get("if-match"),
          id: seen.headers.get("x-request-id"),
        }).toEqual({
          method,
          target,
          body: method === "GET" ? "" : body,
          type: "application/json; charset=utf-8",
          ifMatch: 'W/"3"',
          id: "req-1",
        });
      }
    });
  });

  test("status, headers and body come back unchanged", async () => {
    const lock = '{"ID":"lock-1","Who":"someone@else"}';
    api.on(
      "POST",
      `${STATE}/lock`,
      () =>
        new Response(lock, {
          status: 423,
          headers: {
            "Content-Type": "application/json",
            ETag: 'W/"7"',
            "Retry-After": "5",
            "X-Trace": "t-1",
          },
        }),
    );
    api.on("GET", STATE, () => new Response(null, { status: 204 }));
    await tofu.withProxy(api, async (proxy) => {
      const locked = await proxy.send({
        method: "POST",
        target: `${STATE}/lock`,
        body: "{}",
      });
      expect(locked.status).toBe(423);
      expect(locked.text).toBe(lock);
      expect(locked.headers.get("content-type")).toBe("application/json");
      expect(locked.headers.get("etag")).toBe('W/"7"');
      expect(locked.headers.get("retry-after")).toBe("5");
      expect(locked.headers.get("x-trace")).toBe("t-1");

      const empty = await proxy.send({ target: STATE });
      expect(empty.status).toBe(204);
      expect(empty.text).toBe("");

      const missing = await proxy.send({ target: `${PREFIX}/nothing` });
      expect(missing.status).toBe(404);
      expect(missing.text).toContain("ROUTE_NOT_FOUND");
    });
  });

  test("a compressed response is still readable as its headers describe it", async () => {
    const state = JSON.stringify({ version: 4, padding: "x".repeat(5000) });
    api.on(
      "GET",
      STATE,
      () =>
        new Response(gzipSync(state), {
          headers: {
            "Content-Type": "application/json",
            "Content-Encoding": "gzip",
          },
        }),
    );
    await tofu.withProxy(api, async (proxy) => {
      const response = await proxy.send({
        target: STATE,
        headers: { "Accept-Encoding": "gzip" },
      });
      expect(response.status).toBe(200);
      const zipped = response.headers.get("content-encoding") === "gzip";
      const body = zipped ? gunzipSync(response.body) : response.body;
      expect(body.toString("utf8")).toBe(state);
    });
  });

  test("simultaneous requests each get their own answer", async () => {
    api.on("POST", /\/echo\//, (req) =>
      json(200, { path: req.path, body: req.body }),
    );
    await tofu.withProxy(api, async (proxy) => {
      const ids = Array.from({ length: 20 }, (_, index) => `n${index}`);
      const answers = await Promise.all(
        ids.map((id) =>
          proxy.send({
            method: "POST",
            target: `${PREFIX}/echo/${id}`,
            body: id,
          }),
        ),
      );
      expect(answers.map((answer) => JSON.parse(answer.text))).toEqual(
        ids.map((id) => ({ path: `${PREFIX}/echo/${id}`, body: id })),
      );
    });
  });
});

describe("proxy: what it refuses", () => {
  test("only plain paths under /platform/v1/ pass; the rest is 403", async () => {
    await tofu.withProxy(api, async (proxy) => {
      const before = api.requests.length;
      const targets = [
        "/",
        "/api/deploy/targets",
        "/api/auth/oauth2/token",
        "/platform/v1",
        "/platform/v10/resourceGroups",
        "/platform/v2/resourceGroups",
        "//platform/v1/resourceGroups",
        "/Platform/v1/resourceGroups",
        `${PREFIX}/../../api/deploy/targets`,
        `${PREFIX}/resourceGroups/../resourceGroups`,
        `${PREFIX}/resourceGroups/..`,
        `${PREFIX}/./resourceGroups`,
        `${PREFIX}/resourceGroups/.`,
        `${PREFIX}/%2e%2e/%2e%2e/api/deploy/targets`,
        `${PREFIX}/%2E%2E/%2E%2E/api/deploy/targets`,
        `${PREFIX}/.%2e/resourceGroups`,
        `${PREFIX}/%2e./resourceGroups`,
        `${PREFIX}/%2e/resourceGroups`,
        `${PREFIX}/..?x=1`,
        `${PREFIX}/resourceGroups%2Fshop`,
        `${PREFIX}/resourceGroups%2fshop`,
        `${PREFIX}/resourceGroups%5Cshop`,
        `${PREFIX}/resourceGroups%5cshop`,
        `${PREFIX}/resourceGroups\\shop`,
        `${PREFIX}/..\\..\\api`,
        `${proxy.url}${GROUP}`,
        `${api.url}${GROUP}`,
        `http://example.com${GROUP}`,
      ];
      const statuses: Record<string, number> = {};
      for (const target of targets) {
        statuses[target] = (await proxy.send({ target })).status;
      }
      expect(statuses).toEqual(
        Object.fromEntries(targets.map((target) => [target, 403])),
      );
      expect(api.requests).toHaveLength(before);
    });
  });

  test("CONNECT is 405", async () => {
    await tofu.withProxy(api, async (proxy) => {
      const before = api.requests.length;
      for (const target of [new URL(api.url).host, GROUP]) {
        const response = await proxy.send({ method: "CONNECT", target });
        expect({ target, status: response.status }).toEqual({
          target,
          status: 405,
        });
      }
      expect(api.requests).toHaveLength(before);
    });
  });

  test("a body of exactly 65 MiB is forwarded whole", async () => {
    const lengths: number[] = [];
    api.on("POST", STATE, (req) => {
      lengths.push(req.body.length);
      return json(200, {});
    });
    await tofu.withProxy(api, async (proxy) => {
      const response = await proxy.send({
        method: "POST",
        target: STATE,
        body: Buffer.alloc(BODY_LIMIT, "a"),
      });
      expect(response.status).toBe(200);
      expect(lengths).toEqual([BODY_LIMIT]);
    });
  });

  for (const chunked of [false, true]) {
    const how = chunked ? "a chunked body" : "a body with a Content-Length";
    test(`${how} one byte over 65 MiB is 413 and not forwarded`, async () => {
      api.on("POST", STATE, () => json(200, {}));
      await tofu.withProxy(api, async (proxy) => {
        const response = await proxy.send({
          method: "POST",
          target: STATE,
          body: Buffer.alloc(BODY_LIMIT + 1, "a"),
          chunked,
        });
        expect(response.status).toBe(413);
        expect(
          api.platform("POST", "/tfstate/shop").filter((r) => r.status === 200),
        ).toEqual([]);
        const next = await proxy.send({ target: GROUP });
        expect(next.status).toBe(200);
      });
    });
  }
});

describe("proxy: redirects", () => {
  async function redirected(
    proxy: Proxy,
    location: string,
    status = 302,
  ): Promise<{ status: number; location: string | null; text: string }> {
    api.on(
      "GET",
      `${PREFIX}/moved`,
      () => new Response(null, { status, headers: { Location: location } }),
    );
    const response = await proxy.send({ target: `${PREFIX}/moved` });
    return {
      status: response.status,
      location: response.headers.get("location"),
      text: response.text,
    };
  }

  test("inside the platform API it is rewritten to the proxy", async () => {
    await tofu.withProxy(api, async (proxy) => {
      for (const status of [301, 302, 303, 307, 308]) {
        const answer = await redirected(
          proxy,
          `${api.url}${GROUP}?a=1`,
          status,
        );
        expect(answer.status).toBe(status);
        expect(answer.location).toBe(`${proxy.url}${GROUP}?a=1`);
      }
      const relative = await redirected(proxy, GROUP);
      expect(relative.status).toBe(302);
      expect(new URL(relative.location ?? "", proxy.url).href).toBe(
        `${proxy.url}${GROUP}`,
      );
      const schemeless = await redirected(
        proxy,
        `//${new URL(api.url).host}${GROUP}?a=1`,
      );
      expect(schemeless.status).toBe(302);
      expect(new URL(schemeless.location ?? "", proxy.url).href).toBe(
        `${proxy.url}${GROUP}?a=1`,
      );
      // The proxy hands redirects back; following them is tofu's business.
      expect(api.platform("GET", "/resourceGroups/shop")).toEqual([]);
    });
  });

  test("to another origin or outside /platform/v1/ it is 502 REDIRECT_REFUSED", async () => {
    let elsewhereHits = 0;
    const elsewhere = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => {
        elsewhereHits += 1;
        return new Response("got it");
      },
    });
    try {
      await tofu.withProxy(api, async (proxy) => {
        const other = `127.0.0.1:${elsewhere.port}`;
        for (const location of [
          `http://${other}${GROUP}`,
          `//${other}${GROUP}`,
          `https://${new URL(api.url).host}${GROUP}`,
          `${api.url}/api/deploy/targets`,
          "/api/deploy/targets",
          `${PREFIX}/../../api/deploy/targets`,
        ]) {
          const answer = await redirected(proxy, location);
          expect({ location, status: answer.status }).toEqual({
            location,
            status: 502,
          });
          expect(answer.text).toContain("REDIRECT_REFUSED");
          expect(answer.location).toBeNull();
        }
        expect(elsewhereHits).toBe(0);
        expect(api.requests.some((r) => r.path.startsWith("/api/deploy"))).toBe(
          false,
        );
      });
    } finally {
      elsewhere.stop(true);
    }
  });
});

describe("proxy: Operation-Location", () => {
  const OPERATION = `${PREFIX}/operations/op-1`;
  const BODY = '{"operation":{"id":"op-1"},"resource":null}';

  async function accepted(
    proxy: Proxy,
    headers: Record<string, string>,
    status = 202,
  ) {
    api.on(
      "PUT",
      `${PREFIX}/started`,
      () =>
        new Response(BODY, {
          status,
          headers: {
            "Content-Type": "application/json",
            "Retry-After": "3",
            ...headers,
          },
        }),
    );
    const response = await proxy.send({
      method: "PUT",
      target: `${PREFIX}/started`,
      body: "{}",
    });
    return {
      status: response.status,
      operation: response.headers.get("operation-location"),
      location: response.headers.get("location"),
      retryAfter: response.headers.get("retry-after"),
      text: response.text,
    };
  }

  test("an absolute URL inside the platform API is rewritten to the proxy", async () => {
    await tofu.withProxy(api, async (proxy) => {
      for (const path of [
        OPERATION,
        `${OPERATION}?a=1&b=x%2Fy&b=2&empty=`,
        `${PREFIX}/things/a%20b/x%3Ay?q=caf%C3%A9`,
      ]) {
        const answer = await accepted(proxy, {
          "Operation-Location": `${api.url}${path}`,
        });
        expect(answer).toEqual({
          status: 202,
          operation: `${proxy.url}${path}`,
          location: null,
          retryAfter: "3",
          text: BODY,
        });
      }
    });
  });

  test("it is rewritten whatever the status", async () => {
    await tofu.withProxy(api, async (proxy) => {
      for (const status of [200, 201, 202, 409, 500]) {
        const answer = await accepted(
          proxy,
          { "Operation-Location": `${api.url}${OPERATION}` },
          status,
        );
        expect({ status: answer.status, operation: answer.operation }).toEqual({
          status,
          operation: `${proxy.url}${OPERATION}`,
        });
      }
    });
  });

  test("a //host URL inside the platform API leads to the proxy", async () => {
    await tofu.withProxy(api, async (proxy) => {
      const answer = await accepted(proxy, {
        "Operation-Location": `//${new URL(api.url).host}${OPERATION}?a=1`,
      });
      expect(answer.status).toBe(202);
      expect(answer.operation).not.toBeNull();
      expect(new URL(answer.operation ?? "", proxy.url).href).toBe(
        `${proxy.url}${OPERATION}?a=1`,
      );
    });
  });

  test("a relative value is unchanged", async () => {
    await tofu.withProxy(api, async (proxy) => {
      for (const value of [
        `${OPERATION}?a=1`,
        "operations/op-1",
        "../operations/op-1?x=%2F",
        "?poll=1",
        "/api/deploy/targets",
      ]) {
        const answer = await accepted(proxy, { "Operation-Location": value });
        expect(answer).toEqual({
          status: 202,
          operation: value,
          location: null,
          retryAfter: "3",
          text: BODY,
        });
      }
    });
  });

  test("an absolute value anywhere else is removed, status and body unchanged", async () => {
    await tofu.withProxy(api, async (proxy) => {
      const { host, port } = new URL(api.url);
      for (const value of [
        `https://example.com${OPERATION}`,
        `//example.com${OPERATION}`,
        `https://${host}${OPERATION}`,
        `http://127.0.0.1:${Number(port) === 9 ? 10 : 9}${OPERATION}`,
        `http://${host}@example.com${OPERATION}`,
        `http://127.0.0.1.example.com:${port}${OPERATION}`,
        `${api.url}/api/deploy/targets`,
        `${api.url}/`,
        `${api.url}/platform/v10/operations/op-1`,
        `${api.url}${PREFIX}/../../api/deploy/targets`,
        `${api.url}${PREFIX}/%2e%2e/%2e%2e/api/deploy/targets`,
        `//${host}/api/deploy/targets`,
        `ftp://${host}${OPERATION}`,
      ]) {
        const answer = await accepted(proxy, { "Operation-Location": value });
        expect({ value, ...answer }).toEqual({
          value,
          status: 202,
          operation: null,
          location: null,
          retryAfter: "3",
          text: BODY,
        });
      }
    });
  });

  test("an absolute value that is no valid URL is removed like any other", async () => {
    await tofu.withProxy(api, async (proxy) => {
      const answer = await accepted(proxy, {
        "Operation-Location": `http://example.com:port${OPERATION}`,
      });
      expect(answer).toEqual({
        status: 202,
        operation: null,
        location: null,
        retryAfter: "3",
        text: BODY,
      });
    });
  });

  test("Location and Operation-Location are each judged on their own", async () => {
    await tofu.withProxy(api, async (proxy) => {
      const created = await accepted(
        proxy,
        {
          Location: `${api.url}${GROUP}`,
          "Operation-Location": `https://example.com${OPERATION}`,
        },
        201,
      );
      expect(created).toEqual({
        status: 201,
        operation: null,
        location: `${proxy.url}${GROUP}`,
        retryAfter: "3",
        text: BODY,
      });

      const refused = await accepted(
        proxy,
        {
          Location: `https://example.com${GROUP}`,
          "Operation-Location": `${api.url}${OPERATION}`,
        },
        201,
      );
      expect(refused.status).toBe(502);
      expect(refused.text).toContain("REDIRECT_REFUSED");
      expect(refused.location).toBeNull();
    });
  });

  test("an asynchronous write can be polled through the proxy to its end", async () => {
    api.asyncWrites = true;
    await tofu.withProxy(api, async (proxy) => {
      const started = await proxy.send({
        method: "PUT",
        target: `${GROUP}/providers/Deniz.Data/postgresDatabases/app-db`,
        headers: { "Content-Type": "application/json" },
        body: '{"properties":{}}',
      });
      expect(started.status).toBe(202);
      const poll = new URL(started.headers.get("operation-location") ?? "");
      expect(poll.origin).toBe(proxy.url);
      const statuses: string[] = [];
      for (let i = 0; i < 2; i++) {
        const answer = await proxy.send({
          target: `${poll.pathname}${poll.search}`,
        });
        expect(answer.status).toBe(200);
        statuses.push(JSON.parse(answer.text).status);
      }
      expect(statuses).toEqual(["Running", "Succeeded"]);
    });
  });
});

describe("proxy: keeping the token current", () => {
  test("a token with time left is reused for every request", async () => {
    await signIn(3600);
    await tofu.withProxy(
      api,
      async (proxy) => {
        for (let i = 0; i < 5; i++) await proxy.send({ target: GROUP });
      },
      { auth: "session" },
    );
    expect(api.grants("refresh_token")).toHaveLength(0);
    expect(
      new Set(api.platform("GET").map((r) => r.headers.get("authorization"))),
    ).toEqual(new Set([`Bearer ${latestToken()}`]));
  });

  test("a token about to expire is renewed once for concurrent requests", async () => {
    await signIn(20);
    await tofu.withProxy(
      api,
      async (proxy) => {
        api.sessionExpiresIn = 3600;
        api.tokenRequests = [];
        api.onRefresh = () => Bun.sleep(100);
        const stale = latestToken();
        const answers = await Promise.all(
          Array.from({ length: 8 }, () => proxy.send({ target: GROUP })),
        );
        expect(answers.map((a) => a.status)).toEqual(Array(8).fill(200));
        expect(api.grants("refresh_token")).toHaveLength(1);
        expect(latestToken()).not.toBe(stale);
        for (const request of api.platform("GET")) {
          expect(request.headers.get("authorization")).toBe(
            `Bearer ${latestToken()}`,
          );
        }
      },
      { auth: "session" },
    );
  });

  test("client credentials about to expire are renewed before use", async () => {
    api.clientExpiresIn = 20;
    await tofu.withProxy(api, async (proxy) => {
      const stale = latestToken();
      api.clientExpiresIn = 3600;
      expect((await proxy.send({ target: GROUP })).status).toBe(200);
      const seen = only(api.platform("GET", "/resourceGroups/shop"));
      expect(latestToken()).not.toBe(stale);
      expect(seen.headers.get("authorization")).toBe(`Bearer ${latestToken()}`);
    });
  });

  test("an upstream 401 renews the token and replays the request once", async () => {
    await signIn(3600);
    api.on("POST", STATE, () => json(200, { saved: true }));
    await tofu.withProxy(
      api,
      async (proxy) => {
        api.validTokens.clear();
        const response = await proxy.send({
          method: "POST",
          target: `${STATE}?ID=lock-1`,
          headers: { "Content-Type": "application/json", "X-Trace": "t-1" },
          body: '{"serial":4}',
        });
        expect(response.status).toBe(200);
        expect(JSON.parse(response.text)).toEqual({ saved: true });
        expect(api.grants("refresh_token")).toHaveLength(1);
        const sent = api.platform("POST", "/tfstate/shop");
        expect(sent.map((r) => r.status)).toEqual([401, 200]);
        for (const request of sent) {
          expect(request.target).toBe(`${STATE}?ID=lock-1`);
          expect(request.body).toBe('{"serial":4}');
          expect(request.headers.get("content-type")).toBe("application/json");
          expect(request.headers.get("x-trace")).toBe("t-1");
        }
      },
      { auth: "session" },
    );
  });

  test("a 401 after the replay is passed on, not retried again", async () => {
    await signIn(3600);
    await tofu.withProxy(
      api,
      async (proxy) => {
        api.rejectAll = true;
        const response = await proxy.send({ target: GROUP });
        expect(response.status).toBe(401);
        expect(api.platform("GET")).toHaveLength(2);
        expect(api.grants("refresh_token")).toHaveLength(1);
      },
      { auth: "session" },
    );
  });

  test("concurrent 401s, even ones answered late, cause one renewal", async () => {
    await signIn(3600);
    await tofu.withProxy(
      api,
      async (proxy) => {
        api.validTokens.clear();
        let refused = 0;
        // The first 401s come back at once, the rest after the renewal.
        api.onUnauthorized = async () => {
          refused += 1;
          if (refused > 3) await Bun.sleep(300);
        };
        const answers = await Promise.all(
          Array.from({ length: 6 }, () => proxy.send({ target: GROUP })),
        );
        expect(answers.map((a) => a.status)).toEqual(Array(6).fill(200));
        expect(api.grants("refresh_token")).toHaveLength(1);
      },
      { auth: "session" },
    );
  });

  test("a session renewed during the run is stored for the next command", async () => {
    await signIn(3600);
    await tofu.withProxy(
      api,
      async (proxy) => {
        api.validTokens.clear();
        expect((await proxy.send({ target: GROUP })).status).toBe(200);
      },
      { auth: "session" },
    );
    const renewed = latestToken();
    api.requests = [];
    api.tokenRequests = [];
    const list = await tofu.sandbox.run(api, ["group", "list"], {
      auth: "session",
    });
    expect(list.exitCode).toBe(0);
    expect(api.grants("refresh_token")).toHaveLength(0);
    expect(api.platform("GET")[0]?.headers.get("authorization")).toBe(
      `Bearer ${renewed}`,
    );
  });

  test("a session that ends mid-run answers 401 and says NOT_SIGNED_IN", async () => {
    await signIn(3600);
    const result = await tofu.withProxy(
      api,
      async (proxy) => {
        api.validTokens.clear();
        api.refreshError = "invalid_grant";
        const response = await proxy.send({ target: GROUP });
        expect(response.status).toBe(401);
        expect(response.text).toContain("NOT_SIGNED_IN");
      },
      { auth: "session" },
    );
    expect(result.stderr).toMatch(/^dz: NOT_SIGNED_IN: \S.*$/m);
  });
});

describe("proxy: tokens from DZ_ACCESS_TOKEN_COMMAND", () => {
  test("a JWT with time left is reused, one about to expire is not", async () => {
    const lasting = jwtExpiringIn(3600);
    const tokens = [jwtExpiringIn(20), jwtExpiringIn(20), lasting];
    for (const token of tokens) api.validTokens.add(token);
    const command = await TokenCommand.create(tofu.sandbox, tokens);
    await tofu.withProxy(
      api,
      async (proxy) => {
        // Whatever the start used is stale by now, so ask until the lasting one.
        for (let i = 0; i < 3; i++) await proxy.send({ target: GROUP });
        const runs = await command.runs();
        expect(runs).toBeGreaterThanOrEqual(3);
        for (let i = 0; i < 3; i++) await proxy.send({ target: GROUP });
        expect(await command.runs()).toBe(runs);
        expect(
          api
            .platform("GET")
            .slice(-3)
            .map((r) => r.headers.get("authorization")),
        ).toEqual(Array(3).fill(`Bearer ${lasting}`));
      },
      { env: { DZ_ACCESS_TOKEN_COMMAND: command.line } },
    );
    expect(api.tokenRequests).toEqual([]);
  });

  test("an opaque token is reused, and a 401 forces a new run", async () => {
    api.validTokens.add("first-token");
    api.validTokens.add("second-token");
    const command = await TokenCommand.create(tofu.sandbox, [
      "first-token",
      "second-token",
    ]);
    await tofu.withProxy(
      api,
      async (proxy) => {
        await proxy.send({ target: GROUP });
        await proxy.send({ target: GROUP });
        expect(await command.runs()).toBe(1);
        api.validTokens.delete("first-token");
        expect((await proxy.send({ target: GROUP })).status).toBe(200);
        expect(await command.runs()).toBe(2);
        expect(
          api.platform("GET").map((r) => r.headers.get("authorization")),
        ).toEqual([
          "Bearer first-token",
          "Bearer first-token",
          "Bearer first-token",
          "Bearer second-token",
        ]);
      },
      { env: { DZ_ACCESS_TOKEN_COMMAND: command.line } },
    );
  });

  test("a command that fails mid-run answers 502, says why and can recover", async () => {
    api.validTokens.add("first-token");
    const command = await TokenCommand.create(tofu.sandbox, ["first-token"]);
    const result = await tofu.withProxy(
      api,
      async (proxy) => {
        api.validTokens.clear();
        await command.fail("leaked-output");
        const response = await proxy.send({ target: GROUP });
        expect(response.status).toBe(502);
        expect(response.text).not.toContain("leaked-output");

        await command.recover();
        await command.print(["later-token"]);
        api.validTokens.add("later-token");
        expect((await proxy.send({ target: GROUP })).status).toBe(200);
      },
      { env: { DZ_ACCESS_TOKEN_COMMAND: command.line } },
    );
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toMatch(/^dz: TOKEN_COMMAND_FAILED: \S.*$/m);
    expect(result.stdout + result.stderr).not.toContain("leaked-output");
  });
});

describe("proxy: its lifetime", () => {
  test("the port closes once dz exits", async () => {
    let port = 0;
    await tofu.withProxy(api, async (proxy) => {
      port = proxy.port;
      expect(await accepts("127.0.0.1", port)).toBe(true);
    });
    expect(await accepts("127.0.0.1", port)).toBe(false);
  });

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    test(`${signal} reaches tofu once, which can still unlock`, async () => {
      api.on("POST", `${STATE}/unlock`, () => json(200, {}));
      await tofu.module({ "backend.tf": platformBackend(api) });
      const { dz, held } = await tofu.startHeld(api, {
        unlockOnSignal: true,
        signalExit: 9,
      });
      expect(existsSync(tofu.overridePath)).toBe(true);
      process.kill(dz.pid, signal);
      const result = await dz.result;
      expect(await tofu.signals()).toEqual([signal]);
      expect(await tofu.unlockOutcome()).toBe("200");
      expect(
        only(api.platform("POST", "/tfstate/shop/unlock")).headers.get(
          "authorization",
        ),
      ).toBe(`Bearer ${latestToken()}`);
      expect(result.exitCode).toBe(9);
      expect(existsSync(tofu.overridePath)).toBe(false);
      expect(await accepts("127.0.0.1", proxyOf(held).port)).toBe(false);
    });
  }

  test("a SIGINT to dz's whole process group still reaches tofu once", async () => {
    const { dz } = await tofu.startHeld(
      api,
      { signalExit: 9 },
      { detached: true },
    );
    process.kill(-dz.pid, "SIGINT");
    const result = await dz.result;
    expect(await tofu.signals()).toEqual(["SIGINT"]);
    expect(result.exitCode).toBe(9);
  });

  test("a SIGINT during init stops there and cleans up", async () => {
    await tofu.module({ "backend.tf": platformBackend(api) });
    const { dz } = await tofu.startHeld(api, { hold: "init", signalExit: 9 });
    process.kill(dz.pid, "SIGINT");
    const result = await dz.result;
    expect(await tofu.signals()).toEqual(["SIGINT"]);
    expect(result.exitCode).toBe(9);
    expect(only(await tofu.invocations()).isInit).toBe(true);
    expect(existsSync(tofu.overridePath)).toBe(false);
  });
});

test("no access token or client secret is left in arguments, files or output", async () => {
  api.on("GET", STATE, () => json(200, { version: 4 }));
  api.on("POST", STATE, () => apiError(500, "BOOM", "state store is down"));
  await tofu.module({ "backend.tf": platformBackend(api) });
  let secret = "";
  const result = await tofu.withProxy(api, async (proxy) => {
    secret = proxy.secret;
    await proxy.send({ target: STATE });
    api.validTokens.clear();
    await proxy.send({ method: "POST", target: STATE, body: "{}" });
    api.rejectAll = true;
    await proxy.send({ target: STATE });
    await proxy.raw({ target: STATE });
    await proxy.send({ target: "/api/deploy" });
  });
  const runs = await tofu.invocations();
  const places: Record<string, string> = {
    argv: runs.flatMap((run) => run.args).join("\n"),
    environment: runs.flatMap((run) => Object.values(run.env)).join("\n"),
    module: runs.flatMap((run) => Object.values(run.files)).join("\n"),
    output: result.stdout + result.stderr,
  };
  expect(api.issuedAccess.length).toBeGreaterThanOrEqual(3);
  for (const [place, text] of Object.entries(places)) {
    for (const token of [...api.issuedAccess, CI_CLIENT_SECRET]) {
      expect({ place, leaks: text.includes(token) }).toEqual({
        place,
        leaks: false,
      });
    }
  }
  expect(places.argv).not.toContain(secret);
  expect(places.module).not.toContain(secret);
});

const realTofu = Bun.which("tofu");

describe.skipIf(realTofu === null)("with a real tofu", () => {
  test("applies, saves a plan and applies it in a later run, state and lock on the API", async () => {
    let state: string | null = null;
    let lock: string | null = null;
    const events: string[] = [];
    api.on("GET", STATE, () =>
      state === null
        ? new Response(null, { status: 204 })
        : new Response(state, {
            headers: { "Content-Type": "application/json" },
          }),
    );
    api.on("POST", STATE, (req) => {
      if (lock === null || !lock.includes(req.query.get("ID") ?? "none")) {
        return apiError(409, "STATE_LOCKED", "not the lock holder");
      }
      state = req.body;
      events.push("write");
      return json(200, {});
    });
    api.on("POST", `${STATE}/lock`, (req) => {
      if (lock !== null) return new Response(lock, { status: 423 });
      lock = req.body;
      events.push("lock");
      return json(200, {});
    });
    api.on("POST", `${STATE}/unlock`, () => {
      lock = null;
      events.push("unlock");
      return json(200, {});
    });
    const address = `${api.url}${STATE}`;
    await tofu.module({
      "backend.tf": httpBackend({
        address: `"${address}"`,
        lock_address: `"${address}/lock"`,
        unlock_address: `"${address}/unlock"`,
        lock_method: '"POST"',
        unlock_method: '"POST"',
      }),
      "main.tf": `variable "note" {
  default = "one"
}
resource "terraform_data" "note" {
  input = var.note
}
`,
    });
    const run = (args: string[]) =>
      tofu.sandbox.run(api, ["tofu", ...args], {
        cwd: tofu.moduleDir,
        env: { DZ_TOFU: realTofu ?? "" },
      });

    const applied = await run(["apply", "-auto-approve", "-input=false"]);
    expect(applied.stderr).toBe("");
    expect(applied.exitCode).toBe(0);
    expect(events).toContain("write");
    expect(events[0]).toBe("lock");
    expect(events.at(-1)).toBe("unlock");
    expect(lock).toBeNull();
    expect(state ?? "").toContain('"one"');

    const same = await run(["plan", "-input=false", "-detailed-exitcode"]);
    expect(same.exitCode).toBe(0);

    const planned = await run([
      "plan",
      "-input=false",
      "-detailed-exitcode",
      "-var=note=two",
      "-out=next.tfplan",
    ]);
    expect(planned.exitCode).toBe(2);
    const later = await run(["apply", "-input=false", "next.tfplan"]);
    expect(later.exitCode).toBe(0);
    expect(state ?? "").toContain('"two"');
    expect(lock).toBeNull();

    expect(existsSync(tofu.overridePath)).toBe(false);
    const files = await tofu.sandbox.filesUnder(tofu.moduleDir);
    expect(files).toContain(
      join(tofu.moduleDir, ".terraform", "terraform.tfstate"),
    );
    for (const file of files) {
      const text = await Bun.file(file).text();
      for (const token of [...api.issuedAccess, CI_CLIENT_SECRET]) {
        expect({ file, leaks: text.includes(token) }).toEqual({
          file,
          leaks: false,
        });
      }
    }
  });
});
