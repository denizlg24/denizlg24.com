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
import { SITE_CLIENT_IP_HEADER, SITE_SECRET_HEADER } from "@repo/schemas/site";
import { forwardForm } from "./forward";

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
  answer = () => Response.json({ ok: true });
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

const CONTACT_URL = "https://denizlg24.com/api/contact";

function form(
  headers: Record<string, string> = {},
  body = '{"name":"Jane"}',
): Request {
  return new Request(CONTACT_URL, {
    method: "POST",
    body,
    headers: { "content-type": "application/json", ...headers },
  });
}

async function forwarded(request: Request): Promise<Sent> {
  await forwardForm(request);
  const [only, ...rest] = sent;
  if (!only || rest.length > 0) {
    throw new Error(`expected one call to the admin, saw ${sent.length}`);
  }
  return only;
}

describe("what reaches the admin", () => {
  test.each(["POST", "PATCH", "DELETE"])(
    "keeps the method, path, query and body of a %s",
    async (method) => {
      const body = JSON.stringify({ content: "Olá — ✓" });
      const call = await forwarded(
        new Request(
          "https://denizlg24.com/api/blog/comments?blogId=a%20b&reply=1",
          { method, body, headers: { "content-type": "application/json" } },
        ),
      );

      expect(call.method).toBe(method);
      expect(call.url).toBe(
        "https://admin.example/api/blog/comments?blogId=a%20b&reply=1",
      );
      expect(call.body).toBe(body);
    },
  );

  test("sends a GET without a body", async () => {
    const call = await forwarded(
      new Request("https://denizlg24.com/api/blog/views?blogId=1"),
    );

    expect(call.method).toBe("GET");
    expect(call.url).toBe("https://admin.example/api/blog/views?blogId=1");
    expect(call.body).toBe("");
  });

  test("passes on the content type and user agent", async () => {
    const { headers } = await forwarded(
      form({
        "content-type": "application/json; charset=utf-8",
        "user-agent": "Mozilla/5.0 (Test)",
      }),
    );

    expect(headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(headers.get("user-agent")).toBe("Mozilla/5.0 (Test)");
  });

  test.each([
    "cookie",
    "authorization",
    "referer",
    "accept-language",
    "cf-connecting-ip",
    "x-forwarded-for",
    "x-real-ip",
    "x-custom",
  ])("drops the visitor's %s header", async (name) => {
    const { headers } = await forwarded(form({ [name]: "visitor-value" }));

    expect(headers.get(name)).toBeNull();
  });

  test("replaces a secret and address the visitor made up", async () => {
    const { headers } = await forwarded(
      form({
        [SITE_SECRET_HEADER]: "forged",
        [SITE_CLIENT_IP_HEADER]: "198.51.100.66",
        "cf-connecting-ip": "203.0.113.1",
      }),
    );

    expect(headers.get(SITE_SECRET_HEADER)).toBe("site-secret");
    expect(headers.get(SITE_CLIENT_IP_HEADER)).toBe("203.0.113.1");
  });

  test("never vouches for a made-up address when the real one is unknown", async () => {
    const { headers } = await forwarded(
      form({ [SITE_CLIENT_IP_HEADER]: "198.51.100.66" }),
    );

    expect(headers.get(SITE_CLIENT_IP_HEADER)).not.toBe("198.51.100.66");
  });

  test("names the visitor by cf-connecting-ip ahead of x-forwarded-for", async () => {
    const { headers } = await forwarded(
      form({
        "cf-connecting-ip": "203.0.113.1",
        "x-forwarded-for": "203.0.113.9, 10.0.0.1",
      }),
    );

    expect(headers.get(SITE_CLIENT_IP_HEADER)).toBe("203.0.113.1");
  });

  test("names the visitor by the first x-forwarded-for entry otherwise", async () => {
    const { headers } = await forwarded(
      form({ "x-forwarded-for": "203.0.113.9, 10.0.0.1" }),
    );

    expect(headers.get(SITE_CLIENT_IP_HEADER)).toBe("203.0.113.9");
  });

  test("sends neither secret nor address while no secret is configured", async () => {
    setEnv("REVALIDATE_SECRET", undefined);
    const { headers } = await forwarded(
      form({
        [SITE_SECRET_HEADER]: "forged",
        [SITE_CLIENT_IP_HEADER]: "198.51.100.66",
        "cf-connecting-ip": "203.0.113.1",
      }),
    );

    expect(headers.has(SITE_SECRET_HEADER)).toBe(false);
    expect(headers.has(SITE_CLIENT_IP_HEADER)).toBe(false);
  });
});

describe("the size limit", () => {
  const LIMIT = 64 * 1024;

  test("forwards a body of exactly 64 KiB", async () => {
    const call = await forwarded(form({}, "a".repeat(LIMIT)));

    expect(call.body).toHaveLength(LIMIT);
  });

  test("refuses one byte more without calling the admin", async () => {
    const response = await forwardForm(form({}, "a".repeat(LIMIT + 1)));

    expect(response.status).toBe(413);
    expect(sent).toHaveLength(0);
  });

  test("counts bytes rather than characters", async () => {
    // "€" is three bytes: 21,845 of them are 65,535 bytes, 21,846 are 65,538.
    const under = await forwardForm(form({}, "€".repeat(21_845)));
    expect(under.status).toBe(200);
    expect(sent).toHaveLength(1);

    const over = await forwardForm(form({}, "€".repeat(21_846)));
    expect(over.status).toBe(413);
    expect(sent).toHaveLength(1);
  });
});

describe("what comes back", () => {
  test("returns a refusal with its status, body, type and retry-after", async () => {
    answer = () =>
      new Response('{"error":"Too many requests"}', {
        status: 429,
        headers: {
          "content-type": "application/problem+json",
          "retry-after": "3600",
        },
      });

    const response = await forwardForm(form());

    expect(response.status).toBe(429);
    expect(response.headers.get("content-type")).toBe(
      "application/problem+json",
    );
    expect(response.headers.get("retry-after")).toBe("3600");
    expect(await response.text()).toBe('{"error":"Too many requests"}');
  });

  test("returns a created status with its body", async () => {
    answer = () => Response.json({ ticketId: "TICKET-123" }, { status: 201 });

    const response = await forwardForm(form());

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ticketId: "TICKET-123" });
  });

  test("returns an answer without content", async () => {
    answer = () => new Response(null, { status: 204 });

    const response = await forwardForm(form());

    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
  });

  test("adds no retry-after of its own", async () => {
    const response = await forwardForm(form());

    expect(response.headers.has("retry-after")).toBe(false);
  });

  test("keeps the admin's cookies and caching to itself", async () => {
    answer = () =>
      Response.json(
        { ok: true },
        {
          headers: {
            "set-cookie": "session=abc; Path=/",
            "cache-control": "public, max-age=60",
          },
        },
      );

    const response = await forwardForm(form());

    expect(response.headers.has("set-cookie")).toBe(false);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  test("answers 502 with an error when the admin cannot be reached", async () => {
    answer = () => Promise.reject(new TypeError("fetch failed"));

    const response = await forwardForm(form());

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error: expect.any(String) });
  });
});
