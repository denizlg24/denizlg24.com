import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { createSiteBody, type ImportForm } from "./console/import-model";
import { icons, sites } from "./product-api";

interface Recorded {
  method: string;
  url: URL;
  headers: Headers;
}

const SITE_ID = "/resourceGroups/shop/providers/Deniz.Web/sites/storefront";

const FORM: ImportForm = {
  owner: "denizlg24",
  repo: "shop",
  branch: "main",
  rootDirectory: "",
  framework: null,
  projectSlug: "shop",
  overrides: {
    installCommand: { enabled: false, value: "" },
    buildCommand: { enabled: false, value: "" },
    startCommand: { enabled: false, value: "" },
    dockerfilePath: { enabled: false, value: "" },
  },
  healthPath: "/",
  memoryReservationMb: 256,
  memoryLimitMb: null,
  cpuLimit: 1,
};

let requests: Recorded[] = [];
let restore: () => void = () => {};

function urlOf(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

beforeEach(() => {
  requests = [];
  const fake: typeof fetch = Object.assign(
    async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      requests.push({
        method:
          init?.method ?? (input instanceof Request ? input.method : "GET"),
        url: new URL(urlOf(input), "http://localhost"),
        headers: new Headers(
          init?.headers ??
            (input instanceof Request ? input.headers : undefined),
        ),
      });
      return Response.json(
        { error: { code: "TEST_STOP", message: "recorded" } },
        { status: 500 },
      );
    },
    { preconnect: globalThis.fetch.preconnect },
  );
  const spy = spyOn(globalThis, "fetch").mockImplementation(fake);
  restore = () => spy.mockRestore();
});

afterEach(() => restore());

function only(): Recorded {
  expect(requests).toHaveLength(1);
  const [request] = requests;
  if (!request) throw new Error("no request recorded");
  return request;
}

describe("sites.create", () => {
  test("sends If-None-Match: * by default", async () => {
    await sites.create(SITE_ID, createSiteBody(FORM, {})).catch(() => {});
    const request = only();
    expect(request.method).toBe("PUT");
    expect(request.headers.get("If-None-Match")).toBe("*");
  });

  test("sends If-None-Match: * when replaceFailed is false", async () => {
    await sites
      .create(SITE_ID, createSiteBody(FORM, {}), { replaceFailed: false })
      .catch(() => {});
    expect(only().headers.get("If-None-Match")).toBe("*");
  });

  test("omits If-None-Match when replaceFailed is true", async () => {
    await sites
      .create(SITE_ID, createSiteBody(FORM, {}), { replaceFailed: true })
      .catch(() => {});
    const request = only();
    expect(request.method).toBe("PUT");
    expect(request.headers.has("If-None-Match")).toBe(false);
  });

  test("a replace targets the same site as a first create", async () => {
    const body = createSiteBody(FORM, {});
    await sites.create(SITE_ID, body).catch(() => {});
    await sites.create(SITE_ID, body, { replaceFailed: true }).catch(() => {});
    const [first, replace] = requests;
    expect(replace?.url.pathname).toBe(first?.url.pathname);
    expect(first?.url.pathname.endsWith(SITE_ID)).toBe(true);
  });
});

describe("icons", () => {
  test("a group icon asks for ?hash=<hash>", async () => {
    await icons.group("shop", "abc123").catch(() => {});
    const request = only();
    expect(request.url.searchParams.get("hash")).toBe("abc123");
    expect([...request.url.searchParams.keys()]).toEqual(["hash"]);
    expect(request.url.pathname).toContain("shop");
  });

  test("a site icon asks for ?hash=<hash>", async () => {
    await icons.site(SITE_ID, "f00d").catch(() => {});
    const request = only();
    expect(request.url.searchParams.get("hash")).toBe("f00d");
    expect([...request.url.searchParams.keys()]).toEqual(["hash"]);
    expect(request.url.pathname).toContain("storefront");
  });

  test("a different hash gives a different URL for the same group", async () => {
    await icons.group("shop", "one").catch(() => {});
    await icons.group("shop", "two").catch(() => {});
    const [a, b] = requests;
    expect(a?.url.pathname).toBe(b?.url.pathname);
    expect(a?.url.href).not.toBe(b?.url.href);
  });
});
