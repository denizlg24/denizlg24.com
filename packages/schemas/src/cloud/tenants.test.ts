import { describe, expect, it } from "bun:test";

import {
  type CreateTenantInput,
  type CreateTenantResourceInput,
  createTenantInputSchema,
  createTenantResourceInputSchema,
  tenantSlugSchema,
  type UpdateTenantInput,
  updateTenantInputSchema,
} from "./index";

const NON_URLS = ["", "h", "htt", "https:", "not a url", "example.com"];
const TENANT_URL_FIELDS = ["homepageUrl", "privacyUrl", "termsUrl"] as const;

const BASE_CREATE: CreateTenantInput = { name: "Acme", slug: "acme" };
const BASE_UPDATE: UpdateTenantInput = { name: "Acme" };
const BASE_RESOURCE: CreateTenantResourceInput = {
  identifier: "https://api.example.com",
  name: "Orders API",
};

function safeParseCreate(input: CreateTenantInput) {
  return createTenantInputSchema.safeParse(input);
}

function safeParseUpdate(input: UpdateTenantInput) {
  return updateTenantInputSchema.safeParse(input);
}

function safeParseResource(input: CreateTenantResourceInput) {
  return createTenantResourceInputSchema.safeParse(input);
}

describe("createTenantInputSchema URL fields", () => {
  for (const field of TENANT_URL_FIELDS) {
    for (const value of NON_URLS) {
      it(`rejects ${field} = ${JSON.stringify(value)} without throwing`, () => {
        let result: ReturnType<typeof safeParseCreate> | undefined;
        expect(() => {
          result = safeParseCreate({ ...BASE_CREATE, [field]: value });
        }).not.toThrow();
        expect(result?.success).toBe(false);
      });
    }

    it(`rejects a plain-http ${field}`, () => {
      const result = safeParseCreate({
        ...BASE_CREATE,
        [field]: "http://example.com",
      });
      expect(result.success).toBe(false);
    });

    it(`accepts an absolute https ${field} with a path`, () => {
      const result = safeParseCreate({
        ...BASE_CREATE,
        [field]: "https://example.com/path",
      });
      expect(result.success).toBe(true);
    });

    it(`accepts ${field} = null`, () => {
      const result = safeParseCreate({ ...BASE_CREATE, [field]: null });
      expect(result.success).toBe(true);
    });
  }

  it("accepts a tenant with every URL field absent", () => {
    expect(safeParseCreate(BASE_CREATE).success).toBe(true);
  });

  it("accepts a tenant with all three https URLs set", () => {
    const result = safeParseCreate({
      ...BASE_CREATE,
      homepageUrl: "https://acme.example.com",
      privacyUrl: "https://acme.example.com/privacy",
      termsUrl: "https://acme.example.com/terms",
    });
    expect(result.success).toBe(true);
  });
});

describe("updateTenantInputSchema URL fields", () => {
  for (const field of TENANT_URL_FIELDS) {
    for (const value of NON_URLS) {
      it(`rejects ${field} = ${JSON.stringify(value)} without throwing`, () => {
        let result: ReturnType<typeof safeParseUpdate> | undefined;
        expect(() => {
          result = safeParseUpdate({ ...BASE_UPDATE, [field]: value });
        }).not.toThrow();
        expect(result?.success).toBe(false);
      });
    }

    it(`rejects a plain-http ${field}`, () => {
      const result = safeParseUpdate({ [field]: "http://example.com" });
      expect(result.success).toBe(false);
    });

    it(`accepts an absolute https ${field} with a path`, () => {
      const result = safeParseUpdate({ [field]: "https://example.com/path" });
      expect(result.success).toBe(true);
    });

    it(`accepts ${field} = null`, () => {
      const result = safeParseUpdate({ [field]: null });
      expect(result.success).toBe(true);
    });
  }

  it("accepts an update with every URL field absent", () => {
    expect(safeParseUpdate(BASE_UPDATE).success).toBe(true);
  });
});

describe("createTenantResourceInputSchema identifier", () => {
  for (const value of NON_URLS) {
    it(`rejects identifier = ${JSON.stringify(value)} without throwing`, () => {
      let result: ReturnType<typeof safeParseResource> | undefined;
      expect(() => {
        result = safeParseResource({ ...BASE_RESOURCE, identifier: value });
      }).not.toThrow();
      expect(result?.success).toBe(false);
    });
  }

  it("rejects a plain-http identifier", () => {
    const result = safeParseResource({
      ...BASE_RESOURCE,
      identifier: "http://example.com",
    });
    expect(result.success).toBe(false);
  });

  it("accepts an absolute https identifier with a path", () => {
    const result = safeParseResource({
      ...BASE_RESOURCE,
      identifier: "https://example.com/path",
    });
    expect(result.success).toBe(true);
  });
});

describe("tenantSlugSchema", () => {
  function issueMessages(input: string): string[] {
    const result = tenantSlugSchema.safeParse(input);
    return result.success ? [] : result.error.issues.map((i) => i.message);
  }

  it.each([
    ["acme", "acme"],
    ["a", "a"],
    ["7", "7"],
    ["acme-app-2", "acme-app-2"],
    ["a".repeat(40), "a".repeat(40)],
  ])("accepts %p as %p", (input, expected) => {
    const result = tenantSlugSchema.safeParse(input);
    expect(result.success).toBe(true);
    expect(result.data).toBe(expected);
  });

  it("lowercases its input", () => {
    const result = tenantSlugSchema.safeParse("Acme-App");
    expect(result.success).toBe(true);
    expect(result.data).toBe("acme-app");
  });

  it("trims surrounding whitespace", () => {
    const result = tenantSlugSchema.safeParse("  acme  ");
    expect(result.success).toBe(true);
    expect(result.data).toBe("acme");
  });

  it("trims and lowercases together", () => {
    const result = tenantSlugSchema.safeParse(" ACME-App ");
    expect(result.success).toBe(true);
    expect(result.data).toBe("acme-app");
  });

  it("measures the 40-character limit after trimming", () => {
    const result = tenantSlugSchema.safeParse(` ${"a".repeat(40)} `);
    expect(result.success).toBe(true);
    expect(result.data).toBe("a".repeat(40));
  });

  it.each([
    ["empty", ""],
    ["whitespace only", "   "],
    ["41 characters", "a".repeat(41)],
    ["leading dash", "-acme"],
    ["trailing dash", "acme-"],
    ["lone dash", "-"],
    ["underscore", "acme_app"],
    ["inner space", "acme app"],
    ["dot", "acme.app"],
    ["slash", "acme/app"],
    ["non-ascii letter", "açme"],
  ])("rejects a slug with %s", (_label, input) => {
    expect(tenantSlugSchema.safeParse(input).success).toBe(false);
  });

  it.each(["new", "NEW", "New", " new "])(
    "rejects the reserved slug %p with the message Reserved",
    (input) => {
      const result = tenantSlugSchema.safeParse(input);
      expect(result.success).toBe(false);
      expect(issueMessages(input)).toContain("Reserved");
    },
  );

  it.each(["news", "new-app", "renew"])(
    "accepts %p, which only contains the reserved word",
    (input) => {
      const result = tenantSlugSchema.safeParse(input);
      expect(result.success).toBe(true);
      expect(result.data).toBe(input);
    },
  );
});
