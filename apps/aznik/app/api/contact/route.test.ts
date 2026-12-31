import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import type { ContactInput } from "@repo/schemas";
import { SITE_CLIENT_IP_HEADER, SITE_SECRET_HEADER } from "@repo/schemas/site";
import { POST } from "./route";

const original = {
  ADMIN_ORIGIN: process.env.ADMIN_ORIGIN,
  REVALIDATE_SECRET: process.env.REVALIDATE_SECRET,
};

function setEnv(name: keyof typeof original, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

interface Sent {
  url: string;
  method: string;
  headers: Headers;
  body: string;
}

let sent: Sent[] = [];
let answer: () => Response | Promise<Response>;
const originalFetch = globalThis.fetch;

beforeEach(() => {
  setEnv("ADMIN_ORIGIN", "https://admin.example");
  setEnv("REVALIDATE_SECRET", "site-secret");
  sent = [];
  answer = () =>
    Response.json({ success: true, ticketId: "TICKET-123" }, { status: 201 });
  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init);
        sent.push({
          url: request.url,
          method: request.method,
          headers: request.headers,
          body: await request.text(),
        });
        return answer();
      },
      { preconnect: originalFetch.preconnect },
    ),
  );
  spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => mock.restore());

afterAll(() => {
  setEnv("ADMIN_ORIGIN", original.ADMIN_ORIGIN);
  setEnv("REVALIDATE_SECRET", original.REVALIDATE_SECRET);
});

const LIMIT_BYTES = 32 * 1024;

const valid = {
  topic: "investing",
  name: "Jane Doe",
  email: "jane@example.com",
  message: "I would like to hear more about the round.",
} satisfies ContactInput;

function rawRequest(
  body: string,
  headers: Record<string, string> = {},
): Request {
  return new Request("https://aznik.example/api/contact", {
    method: "POST",
    body,
    headers: { "content-type": "application/json", ...headers },
  });
}

function jsonRequest(
  body: object,
  headers: Record<string, string> = {},
): Request {
  return rawRequest(JSON.stringify(body), headers);
}

function onlySent(): Sent {
  const [only, ...rest] = sent;
  if (!only || rest.length > 0) {
    throw new Error(`expected one call to the admin, saw ${sent.length}`);
  }
  return only;
}

async function forwarded(request: Request): Promise<Sent> {
  await POST(request);
  return onlySent();
}

async function expectError(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({
    error: expect.stringMatching(/\S/),
  });
}

function bodyOfBytes(size: number): string {
  const empty = JSON.stringify({ ...valid, message: "" });
  return JSON.stringify({ ...valid, message: "a".repeat(size - empty.length) });
}

describe("a valid message", () => {
  test("answers 201 with the ticket as the reference", async () => {
    const response = await POST(jsonRequest(valid));

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ reference: "TICKET-123" });
  });

  test("is posted as JSON to the admin's contact endpoint", async () => {
    const call = await forwarded(jsonRequest(valid));

    expect(call.method).toBe("POST");
    expect(call.url).toBe("https://admin.example/api/contact");
    expect(call.headers.get("content-type")).toStartWith("application/json");
  });

  test("goes to the public admin host when none is configured", async () => {
    setEnv("ADMIN_ORIGIN", undefined);

    const call = await forwarded(jsonRequest(valid));

    expect(call.url).toBe("https://admin.denizlg24.com/api/contact");
  });

  test("carries the visitor's fields and the Aznik source", async () => {
    const call = await forwarded(
      jsonRequest({ ...valid, company: "Olá — Capital" }),
    );

    expect(JSON.parse(call.body)).toEqual({
      topic: "investing",
      name: "Jane Doe",
      email: "jane@example.com",
      message: "I would like to hear more about the round.",
      company: "Olá — Capital",
      source: "aznik",
    });
  });

  test("needs no company", async () => {
    const call = await forwarded(jsonRequest(valid));

    expect(JSON.parse(call.body)).toEqual({ ...valid, source: "aznik" });
  });

  test.each(["investing", "collaborating", "early-access", "press", "other"])(
    "may be about %s",
    async (topic) => {
      const response = await POST(jsonRequest({ ...valid, topic }));

      expect(response.status).toBe(201);
      expect(JSON.parse(onlySent().body)).toMatchObject({ topic });
    },
  );

  test("keeps the Aznik source when the visitor names another", async () => {
    const response = await POST(jsonRequest({ ...valid, source: "portfolio" }));

    expect(response.status).toBe(201);
    expect(JSON.parse(onlySent().body)).toEqual({ ...valid, source: "aznik" });
  });

  test("loses the fields the form does not have", async () => {
    const call = await forwarded(
      jsonRequest({
        ...valid,
        ticketId: "TICKET-FORGED",
        ipAddress: "198.51.100.1",
        status: "archived",
        nested: { admin: true },
      }),
    );

    expect(JSON.parse(call.body)).toEqual({ ...valid, source: "aznik" });
  });
});

describe("an invalid message", () => {
  const { topic: _topic, ...withoutTopic } = valid;
  const { name: _name, ...withoutName } = valid;
  const { email: _email, ...withoutEmail } = valid;
  const { message: _message, ...withoutMessage } = valid;

  test.each<[string, object]>([
    ["no topic", withoutTopic],
    ["an unknown topic", { ...valid, topic: "gossip" }],
    ["an empty topic", { ...valid, topic: "" }],
    ["no name", withoutName],
    ["a 1-character name", { ...valid, name: "J" }],
    ["no email", withoutEmail],
    ["a malformed email", { ...valid, email: "jane at example.com" }],
    ["no message", withoutMessage],
    ["a 9-character message", { ...valid, message: "123456789" }],
    ["a 121-character company", { ...valid, company: "c".repeat(121) }],
    ["a company that is not text", { ...valid, company: 7 }],
    ["no fields", {}],
  ])("with %s is a 400 and is not sent", async (_case, body) => {
    await expectError(await POST(jsonRequest(body)), 400);
    expect(sent).toEqual([]);
  });

  test.each([
    ["nothing", ""],
    ["plain text", "hello there"],
    ["truncated JSON", '{"topic":"investing"'],
    ["form data", "topic=investing&name=Jane"],
    ["null", "null"],
    ["an array", "[]"],
    ["a JSON string", '"hello there"'],
  ])("whose body is %s is a 400 and is not sent", async (_case, body) => {
    await expectError(await POST(rawRequest(body)), 400);
    expect(sent).toEqual([]);
  });

  test.each<[string, object]>([
    ["2-character name", { ...valid, name: "Jo" }],
    ["10-character message", { ...valid, message: "1234567890" }],
    ["120-character company", { ...valid, company: "c".repeat(120) }],
  ])("does not include one with a %s", async (_case, body) => {
    const response = await POST(jsonRequest(body));

    expect(response.status).toBe(201);
    expect(JSON.parse(onlySent().body)).toEqual({ ...body, source: "aznik" });
  });
});

describe("the size limit", () => {
  test("lets a body of exactly 32 KiB through", async () => {
    const body = bodyOfBytes(LIMIT_BYTES);
    expect(Buffer.byteLength(body)).toBe(LIMIT_BYTES);

    const response = await POST(rawRequest(body));

    expect(response.status).toBe(201);
    expect(sent).toHaveLength(1);
  });

  test("refuses a body one byte over 32 KiB", async () => {
    const body = bodyOfBytes(LIMIT_BYTES + 1);
    expect(Buffer.byteLength(body)).toBe(LIMIT_BYTES + 1);

    await expectError(await POST(rawRequest(body)), 413);
    expect(sent).toEqual([]);
  });

  test("counts bytes, not characters", async () => {
    const body = JSON.stringify({ ...valid, message: "€".repeat(12_000) });
    expect(body.length).toBeLessThan(LIMIT_BYTES);
    expect(Buffer.byteLength(body)).toBeGreaterThan(LIMIT_BYTES);

    await expectError(await POST(rawRequest(body)), 413);
    expect(sent).toEqual([]);
  });

  test("does not trust a content length that understates the body", async () => {
    const request = rawRequest(bodyOfBytes(LIMIT_BYTES + 1), {
      "content-length": "100",
    });

    await expectError(await POST(request), 413);
    expect(sent).toEqual([]);
  });

  test("applies to a body that is not JSON", async () => {
    await expectError(await POST(rawRequest("a".repeat(LIMIT_BYTES + 1))), 413);
    expect(sent).toEqual([]);
  });
});

describe("when the admin does not take the message", () => {
  test("passes on that the visitor is rate limited", async () => {
    answer = () => Response.json({ error: "upstream-detail" }, { status: 429 });

    await expectError(await POST(jsonRequest(valid)), 429);
  });

  test.each([400, 401, 403, 404, 500, 503])(
    "answers 502 to a %i",
    async (status) => {
      answer = () => Response.json({ error: "upstream-detail" }, { status });

      await expectError(await POST(jsonRequest(valid)), 502);
    },
  );

  test("answers 502 when the admin cannot be reached", async () => {
    answer = () => {
      throw new TypeError("connect ECONNREFUSED upstream-detail");
    };

    await expectError(await POST(jsonRequest(valid)), 502);
  });

  test.each<[string, () => Response]>([
    [
      "a success without a ticket",
      () => Response.json({ success: true }, { status: 201 }),
    ],
    [
      "a page instead of JSON",
      () => new Response("<html>upstream-detail</html>", { status: 201 }),
    ],
  ])("answers 502 to %s", async (_case, respond) => {
    answer = respond;

    await expectError(await POST(jsonRequest(valid)), 502);
  });

  test.each<[string, () => Response]>([
    [
      "a JSON error",
      () => Response.json({ error: "upstream-detail" }, { status: 500 }),
    ],
    ["a text error", () => new Response("upstream-detail", { status: 500 })],
    [
      "a network error",
      () => {
        throw new Error("upstream-detail");
      },
    ],
  ])("keeps the wording of %s to itself", async (_case, respond) => {
    answer = respond;

    const response = await POST(jsonRequest(valid));

    expect(await response.text()).not.toContain("upstream-detail");
  });
});

describe("what the admin learns about the visitor", () => {
  test("vouches for the connecting address with the secret", async () => {
    const { headers } = await forwarded(
      jsonRequest(valid, {
        "cf-connecting-ip": "203.0.113.1",
        "x-forwarded-for": "203.0.113.2, 10.0.0.1",
      }),
    );

    expect(headers.get(SITE_SECRET_HEADER)).toBe("site-secret");
    expect(headers.get(SITE_CLIENT_IP_HEADER)).toBe("203.0.113.1");
  });

  test.each([
    ["203.0.113.2", "203.0.113.2"],
    ["203.0.113.2, 10.0.0.1, 10.0.0.2", "203.0.113.2"],
    ["2001:db8::1, 10.0.0.1", "2001:db8::1"],
  ])(
    "takes the first forwarded address of %p without a connecting one",
    async (forwardedFor, address) => {
      const { headers } = await forwarded(
        jsonRequest(valid, { "x-forwarded-for": forwardedFor }),
      );

      expect(headers.get(SITE_SECRET_HEADER)).toBe("site-secret");
      expect(headers.get(SITE_CLIENT_IP_HEADER)).toBe(address);
    },
  );

  test("sends neither header without a secret", async () => {
    setEnv("REVALIDATE_SECRET", undefined);

    const { headers } = await forwarded(
      jsonRequest(valid, { "cf-connecting-ip": "203.0.113.1" }),
    );

    expect(headers.has(SITE_SECRET_HEADER)).toBe(false);
    expect(headers.has(SITE_CLIENT_IP_HEADER)).toBe(false);
  });

  test("replaces the visitor's own values for the two headers", async () => {
    const { headers } = await forwarded(
      jsonRequest(valid, {
        "cf-connecting-ip": "203.0.113.1",
        [SITE_SECRET_HEADER]: "forged-secret",
        [SITE_CLIENT_IP_HEADER]: "198.51.100.1",
      }),
    );

    expect(headers.get(SITE_SECRET_HEADER)).toBe("site-secret");
    expect(headers.get(SITE_CLIENT_IP_HEADER)).toBe("203.0.113.1");
  });

  test("drops the visitor's own values for the two headers without a secret", async () => {
    setEnv("REVALIDATE_SECRET", undefined);

    const { headers } = await forwarded(
      jsonRequest(valid, {
        "cf-connecting-ip": "203.0.113.1",
        [SITE_SECRET_HEADER]: "forged-secret",
        [SITE_CLIENT_IP_HEADER]: "198.51.100.1",
      }),
    );

    expect(headers.has(SITE_SECRET_HEADER)).toBe(false);
    expect(headers.has(SITE_CLIENT_IP_HEADER)).toBe(false);
  });

  test("does not fall back to an address the visitor claims", async () => {
    const { headers } = await forwarded(
      jsonRequest(valid, { [SITE_CLIENT_IP_HEADER]: "198.51.100.1" }),
    );

    expect(headers.get(SITE_CLIENT_IP_HEADER)).not.toBe("198.51.100.1");
  });

  test("keeps cookies and credentials back", async () => {
    const { headers } = await forwarded(
      jsonRequest(valid, {
        cookie: "session=visitor",
        authorization: "Bearer visitor",
      }),
    );

    expect(headers.has("cookie")).toBe(false);
    expect(headers.has("authorization")).toBe(false);
  });

  test("passes on the user agent", async () => {
    const { headers } = await forwarded(
      jsonRequest(valid, { "user-agent": "Visitor/1.0" }),
    );

    expect(headers.get("user-agent")).toBe("Visitor/1.0");
  });
});
