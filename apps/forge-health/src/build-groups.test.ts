import { describe, expect, it } from "bun:test";

import { buildGroups } from "./build-groups";
import { checksConfigFromEnv } from "./checks-config";
import type { FetchLike } from "./probes";

const TOKEN = "a".repeat(40);

function recordingFetch(): { fetch: FetchLike; urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    fetch: async (input) => {
      urls.push(input);
      if (input.endsWith("/sites")) return Response.json({ sites: [] });
      if (input.endsWith("/deep")) {
        return Response.json({
          status: "ok",
          timestamp: new Date().toISOString(),
          checks: {},
        });
      }
      return new Response("ok");
    },
  };
}

async function fetchedUrls(env: Record<string, string>): Promise<{
  urls: string[];
  areas: string[];
}> {
  const fake = recordingFetch();
  const built = buildGroups({
    config: checksConfigFromEnv({
      ...env,
      FORGE_HEALTH_STATE_DIR: "/nonexistent/forge-health-test",
    }),
    readCredential: async (name) => {
      throw new Error(`no credential ${name} in tests`);
    },
    underPressure: () => false,
    fetchImplementation: fake.fetch,
    onError: () => undefined,
  });
  try {
    for (const group of built.groups) await group.tick();
    return { urls: fake.urls, areas: built.groups.map((group) => group.area) };
  } finally {
    built.groups.forEach((group) => group.stop());
    await built.close();
  }
}

describe("buildGroups from the env", () => {
  it("builds no group from an empty env", async () => {
    const built = buildGroups({
      config: checksConfigFromEnv({}),
      readCredential: async () => "",
      underPressure: () => false,
    });
    expect(built.groups).toEqual([]);
    await built.close();
  });

  it("probes meili at /health under its base URL", async () => {
    const { urls, areas } = await fetchedUrls({
      MEILI_HEALTH_URL: "http://127.0.0.1:7700",
    });
    expect(areas).toEqual(["meili"]);
    expect(urls).toEqual(["http://127.0.0.1:7700/health"]);
  });

  it("joins the control plane routes onto API_URL without a doubled slash", async () => {
    const { urls } = await fetchedUrls({
      API_URL: "http://127.0.0.1:3000",
      FORGE_HEALTH_API_TOKEN: TOKEN,
      FORGE_HEALTH_SITES: "off",
    });
    expect(urls).toContain("http://127.0.0.1:3000/healthz");
    expect(urls).toContain(
      "http://127.0.0.1:3000/healthz/status/forge-health/deep",
    );
    for (const url of urls)
      expect(url.replace(/^\w+:\/\//, "")).not.toContain("//");
  });

  it("fetches the site list from the API's sites route", async () => {
    const { urls } = await fetchedUrls({
      API_URL: "http://127.0.0.1:3000/",
      FORGE_HEALTH_API_TOKEN: TOKEN,
      EDGE_URL: "http://127.0.0.1:8080/",
    });
    expect(urls).toContain(
      "http://127.0.0.1:3000/healthz/status/forge-health/sites",
    );
    for (const url of urls)
      expect(url.replace(/^\w+:\/\//, "")).not.toContain("//");
  });
});
