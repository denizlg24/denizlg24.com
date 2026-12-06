import { describe, expect, test } from "bun:test";
import { RESOURCE_TYPES } from "@repo/schemas/platform";

import { groupHcl, resourceHcl } from "./terraform";

const SITE_PROPERTIES = {
  projectSlug: "shortn",
  repository: {
    owner: "denizlg24",
    name: "shortn",
    productionBranch: "main",
  },
  rootDirectory: null,
  framework: null,
  builder: "auto",
  runtime: null,
  runtimeVersion: null,
  healthPath: "/",
  memoryReservationMb: 256,
  memoryLimitMb: null,
  cpuLimit: 1,
  autoDeploy: true,
  previewDeploys: true,
  pausedAt: null,
};

const RESOURCE_BLOCK = /resource\s+"([a-z0-9_]+)"\s+"([^"]+)"\s*\{/g;

function blocks(hcl: string): { tfType: string; label: string }[] {
  return [...hcl.matchAll(RESOURCE_BLOCK)].map((match) => ({
    tfType: match[1] ?? "",
    label: match[2] ?? "",
  }));
}

function siteHcl(name: string, tags: Record<string, string> = {}) {
  return resourceHcl({
    type: "Deniz.Web/sites",
    group: "shortn-prod",
    name,
    tags,
    properties: SITE_PROPERTIES,
  });
}

describe("resourceHcl", () => {
  test("a site is one resource block labelled by its name", () => {
    const hcl = siteHcl("shortn-web") ?? "";
    expect(hcl).not.toBe("");
    const found = blocks(hcl);
    expect(found.length).toBe(1);
    expect(found[0]?.label).toBe("shortn_web");
  });

  test("the block carries the name", () => {
    expect(siteHcl("shortn-web") ?? "").toMatch(/\bname\s*=\s*"shortn-web"/);
  });

  test("the group is a quoted literal, not a reference", () => {
    expect(siteHcl("shortn-web") ?? "").toMatch(/\bgroup\s*=\s*"shortn-prod"/);
  });

  test("tags appear when there are any", () => {
    const hcl =
      siteHcl("shortn-web", { product: "shortn", stage: "prod" }) ?? "";
    expect(hcl).toMatch(/\btags\s*=/);
    expect(hcl).toMatch(/"?product"?\s*=\s*"shortn"/);
    expect(hcl).toMatch(/"?stage"?\s*=\s*"prod"/);
  });

  test("no tags means no tags attribute", () => {
    expect(siteHcl("shortn-web") ?? "").not.toMatch(/\btags\s*=/);
  });

  test("the label is lower-cased", () => {
    expect(blocks(siteHcl("Shortn-Web") ?? "")[0]?.label).toBe("shortn_web");
  });

  test("every character outside [a-z0-9_] becomes an underscore", () => {
    expect(blocks(siteHcl("a.b-c d") ?? "")[0]?.label).toBe("a_b_c_d");
  });

  test("a label that would start with a digit is prefixed r_", () => {
    expect(blocks(siteHcl("9lives") ?? "")[0]?.label).toBe("r_9lives");
  });

  test("a label already starting with an underscore is not prefixed", () => {
    expect(blocks(siteHcl("_web") ?? "")[0]?.label).toBe("_web");
  });

  test("the read-only deployments feed has no Terraform type", () => {
    expect(
      resourceHcl({
        type: "Deniz.Web/sites/deployments",
        group: "shortn-prod",
        name: "first",
        tags: {},
        properties: {
          kind: "production",
          status: "ready",
          gitRef: "refs/heads/main",
          gitSha: "abc",
          hostname: "x.example.com",
        },
      }),
    ).toBeNull();
  });

  test("every type gives null or exactly one block quoting its group", () => {
    for (const type of RESOURCE_TYPES) {
      const hcl = resourceHcl({
        type,
        group: "shortn-prod",
        name: "thing-one",
        tags: {},
        properties: {},
      });
      if (hcl === null) continue;
      expect(blocks(hcl).length).toBe(1);
      expect(hcl).toMatch(/\bgroup\s*=\s*"shortn-prod"/);
    }
  });
});

describe("groupHcl", () => {
  test("is a deniz_resource_group block with the name", () => {
    const hcl = groupHcl("shortn-prod", {});
    const found = blocks(hcl);
    expect(found.length).toBe(1);
    expect(found[0]?.tfType).toBe("deniz_resource_group");
    expect(hcl).toMatch(/\bname\s*=\s*"shortn-prod"/);
  });

  test("has no tags attribute without tags", () => {
    expect(groupHcl("shortn-prod", {})).not.toMatch(/\btags\s*=/);
  });

  test("carries the tags when there are any", () => {
    const hcl = groupHcl("shortn-prod", { product: "shortn", stage: "prod" });
    expect(hcl).toMatch(/\btags\s*=/);
    expect(hcl).toMatch(/"?product"?\s*=\s*"shortn"/);
    expect(hcl).toMatch(/"?stage"?\s*=\s*"prod"/);
  });
});
