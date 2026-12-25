import { describe, expect, test } from "bun:test";
import {
  getRedirectUrl,
  getRewrittenUrl,
  unstable_doesMiddlewareMatch,
} from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { config, proxy } from "./proxy";

const SITE = "https://site.example";

async function respond(headers: Record<string, string>, path = "/api/hours") {
  return proxy(new NextRequest(`${SITE}${path}`, { headers }));
}

/**
 * The headers Next sends upstream: the incoming ones, unless the response
 * carries an override list, which then is the whole set.
 */
async function upstream(
  headers: Record<string, string>,
): Promise<Record<string, string>> {
  const response = await respond(headers);
  const overrides = response.headers.get("x-middleware-override-headers");
  if (overrides === null) return Object.fromEntries(new Headers(headers));
  const sent: Record<string, string> = {};
  for (const name of overrides.split(",").map((part) => part.trim())) {
    const value = response.headers.get(`x-middleware-request-${name}`);
    if (name && value !== null) sent[name.toLowerCase()] = value;
  }
  return sent;
}

describe("the proxied request", () => {
  test("continues without a redirect, a rewrite or an answer", async () => {
    const response = await respond({
      "cf-connecting-ip": "203.0.113.7",
      "cf-ray": "8f00",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(getRedirectUrl(response)).toBeNull();
    expect(getRewrittenUrl(response)).toBeNull();
    expect(await response.text()).toBe("");
  });

  test("continues when it carries no headers to change", async () => {
    const response = await respond({});
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(getRewrittenUrl(response)).toBeNull();
  });
});

describe("Cloudflare's headers", () => {
  test.each([
    "cf-connecting-ip",
    "cf-ray",
    "cf-visitor",
    "cf-ipcountry",
    "cf-worker",
    "cf-access-jwt-assertion",
    "cf-something-new",
    "cdn-loop",
    "CF-Ray",
    "Cf-Connecting-IP",
    "CDN-Loop",
  ])("%s is not sent upstream", async (name) => {
    const sent = await upstream({ [name]: "value", accept: "text/html" });
    expect(sent).not.toHaveProperty(name.toLowerCase());
    expect(sent.accept).toBe("text/html");
  });

  test("headers that only resemble them are sent", async () => {
    const lookalikes = {
      "x-cf-ray": "a",
      cfray: "b",
      "cdn-loop-count": "c",
      "x-cdn-loop": "d",
    };
    expect(await upstream({ ...lookalikes, "cf-ray": "8f00" })).toEqual(
      lookalikes,
    );
  });
});

describe("x-forwarded-for", () => {
  test("is the connecting address when the client sent none", async () => {
    const sent = await upstream({ "cf-connecting-ip": "203.0.113.7" });
    expect(sent["x-forwarded-for"]).toBe("203.0.113.7");
  });

  test("replaces whatever the client sent", async () => {
    const sent = await upstream({
      "X-Forwarded-For": "10.0.0.1, 198.51.100.9",
      "CF-Connecting-IP": "2001:db8::7",
    });
    expect(sent["x-forwarded-for"]).toBe("2001:db8::7");
  });

  test("stays as it came without a connecting address", async () => {
    const sent = await upstream({
      "x-forwarded-for": "198.51.100.9, 10.0.0.1",
      "cf-ray": "8f00",
    });
    expect(sent["x-forwarded-for"]).toBe("198.51.100.9, 10.0.0.1");
  });

  test("is not invented when neither header came", async () => {
    expect(await upstream({ "cf-ray": "8f00" })).not.toHaveProperty(
      "x-forwarded-for",
    );
  });
});

test("a request through Cloudflare arrives with everything else unchanged", async () => {
  const kept = {
    accept: "application/json",
    authorization: "Bearer a.b.c",
    "content-type": "application/json; charset=utf-8",
    cookie: "__Host-denizlg24-admin=sealed; theme=dark",
    "user-agent": "Mozilla/5.0 (Macintosh)",
    "x-forwarded-proto": "https",
  };
  expect(
    await upstream({
      ...kept,
      "cdn-loop": "cloudflare; loops=1",
      "cf-connecting-ip": "203.0.113.7",
      "cf-ipcountry": "PT",
      "cf-ray": "8f00-LIS",
      "cf-visitor": '{"scheme":"https"}',
      "x-forwarded-for": "10.0.0.1",
    }),
  ).toEqual({ ...kept, "x-forwarded-for": "203.0.113.7" });
});

describe("the matcher", () => {
  const matches = (path: string) =>
    unstable_doesMiddlewareMatch({ config, url: `${SITE}${path}` });

  test.each([
    "/api/hours",
    "/api/admin/notes/1",
    "/api/hours?week=2",
    "/assets/logo.svg",
    "/assets/a/b/c.js",
    "/icon.png",
    "/apple-touch-icon.png",
  ])("covers %s", (path) => {
    expect(matches(path)).toBe(true);
  });

  test.each([
    "/",
    "/blog/x",
    "/projects",
    "/refresh",
    "/blog/x.png",
    "/apiary",
    "/iconpng",
  ])("leaves %s alone", (path) => {
    expect(matches(path)).toBe(false);
  });
});
