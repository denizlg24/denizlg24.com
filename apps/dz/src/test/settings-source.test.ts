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
import {
  type SettingsSourcePreview,
  type SettingsSourceResult,
  settingsSourcePreviewRequestSchema,
  settingsSourcePreviewSchema,
  settingsSourceRequestSchema,
} from "@repo/schemas/platform";

import { groupFixture, siteFixture } from "./fixtures";
import {
  apiError,
  bodyOf,
  type DzResult,
  FakeApi,
  json,
  only,
  PREFIX,
  parseJson,
  Sandbox,
} from "./harness";

setDefaultTimeout(40_000);

const SOURCE =
  "/resourceGroups/prod/providers/Deniz.Web/sites/web/settingsSource";
const PREVIEW = `${SOURCE}/preview`;

const COMPARISON: SettingsSourcePreview = {
  source: "legacy",
  target: "platform",
  ready: false,
  environments: [
    {
      environment: "production",
      kind: "production",
      status: "compared",
      missing: ["ONLY_LEGACY"],
      extra: ["ONLY_PLATFORM"],
      different: ["CHANGED_KEY"],
      same: ["SAME_KEY"],
      unresolved: [],
      provided: [],
    },
    {
      environment: "staging",
      kind: "environment",
      status: "platform-failed",
      missing: [],
      extra: [],
      different: [],
      same: [],
      unresolved: ["LOST_KEY"],
      provided: [],
    },
  ],
};
const SWITCHED: SettingsSourceResult = { ...COMPARISON, changed: true };

let api: FakeApi;
let sandbox: Sandbox;

beforeAll(() => {
  api = new FakeApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  api.reset();
  api.addGroup(groupFixture("prod"));
  api.addResource(siteFixture("prod", "web"));
  api.on("GET", `${PREFIX}${SOURCE}`, () => json(200, { source: "legacy" }));
  api.on("POST", `${PREFIX}${PREVIEW}`, () => json(200, COMPARISON));
  api.on("PUT", `${PREFIX}${SOURCE}`, () => json(200, SWITCHED));
  sandbox = await Sandbox.create();
});
afterEach(async () => {
  await sandbox.dispose();
});

async function dz(...args: string[]): Promise<DzResult> {
  return await sandbox.run(api, [
    "site",
    "settings-source",
    ...args,
    "-g",
    "prod",
  ]);
}

function lineWith(output: string, text: string): string {
  return only(output.split("\n").filter((line) => line.includes(text)));
}

describe("show", () => {
  test("prints the source", async () => {
    const result = await dz("show", "web");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("legacy");
    expect(api.writes()).toHaveLength(0);
  });

  test("-o json prints the API's answer", async () => {
    const result = await dz("show", "web", "-o", "json");
    expect(result.exitCode).toBe(0);
    expect(parseJson(result.stdout)).toEqual({ source: "legacy" });
  });
});

describe("preview", () => {
  function requested() {
    return settingsSourcePreviewRequestSchema.parse(
      bodyOf(only(api.platform("POST", PREVIEW))) ?? {},
    ).source;
  }

  test("compares with platform unless told otherwise and switches nothing", async () => {
    const result = await dz("preview", "web");
    expect(result.exitCode).toBe(0);
    expect(requested()).toBe("platform");
    expect(api.platform("PUT")).toHaveLength(0);
  });

  test("compares with the source it is given", async () => {
    expect((await dz("preview", "web", "legacy")).exitCode).toBe(0);
    expect(requested()).toBe("legacy");
  });

  test("lists each key on a line with its environment and state", async () => {
    const { stdout } = await dz("preview", "web");
    for (const [key, state] of [
      ["ONLY_LEGACY", "missing"],
      ["ONLY_PLATFORM", "extra"],
      ["CHANGED_KEY", "different"],
    ] as const) {
      const line = lineWith(stdout, key);
      expect(line).toContain("production");
      expect(line).toContain(state);
    }
    const lost = lineWith(stdout, "LOST_KEY");
    expect(lost).toContain("staging");
    expect(lost).not.toContain("production");
  });

  test("-o json prints the API's answer", async () => {
    const result = await dz("preview", "web", "-o", "json");
    expect(parseJson(result.stdout)).toEqual(COMPARISON);
  });
});

describe("set", () => {
  function sent() {
    return settingsSourceRequestSchema.parse(
      bodyOf(only(api.platform("PUT", SOURCE))),
    );
  }

  test("PUTs the source with nothing accepted", async () => {
    expect((await dz("set", "web", "platform")).exitCode).toBe(0);
    expect(sent()).toEqual({ source: "platform", accept: [] });
  });

  test("sends every --accept as an environment and a key", async () => {
    const result = await dz(
      "set",
      "web",
      "legacy",
      "--accept",
      "production:CHANGED_KEY",
      "--accept",
      "staging:nextPublicApi",
    );
    expect(result.exitCode).toBe(0);
    expect(sent()).toEqual({
      source: "legacy",
      accept: [
        { environment: "production", key: "CHANGED_KEY" },
        { environment: "staging", key: "nextPublicApi" },
      ],
    });
  });

  test("-o json prints the API's answer", async () => {
    const result = await dz("set", "web", "platform", "-o", "json");
    expect(parseJson(result.stdout)).toEqual(SWITCHED);
  });

  test("a refused switch exits 1 with the API's code", async () => {
    api.on("PUT", `${PREFIX}${SOURCE}`, () =>
      apiError(409, "SETTINGS_SOURCE_DIFFERS", "production: CHANGED_KEY"),
    );
    const result = await dz("set", "web", "platform");
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("SETTINGS_SOURCE_DIFFERS");
    expect(result.stderr).toContain("CHANGED_KEY");
  });
});

describe("a preview slot that is not in use", () => {
  const unused: SettingsSourcePreview = {
    ...COMPARISON,
    environments: [
      ...COMPARISON.environments,
      {
        environment: "preview",
        kind: "preview",
        status: "legacy-failed",
        missing: [],
        extra: [],
        different: [],
        same: [],
        unresolved: ["UNUSED_KEY"],
        provided: [],
        inUse: false,
      },
    ],
  };
  const switched: SettingsSourceResult = { ...unused, changed: true };

  beforeEach(() => {
    api.on("POST", `${PREFIX}${PREVIEW}`, () => json(200, unused));
    api.on("PUT", `${PREFIX}${SOURCE}`, () => json(200, switched));
  });

  /** The STATE cell of the row that names `key`. */
  function stateOf(output: string, key: string): string | undefined {
    const column = lineWith(output, "STATE").indexOf("STATE");
    return lineWith(output, key).slice(column).trim().split(/\s+/)[0];
  }

  test("preview prints not-in-use as its state and no other slot's", async () => {
    const { exitCode, stdout } = await dz("preview", "web");
    expect(exitCode).toBe(0);
    expect(stateOf(stdout, "UNUSED_KEY")).toBe("not-in-use");
    expect(lineWith(stdout, "UNUSED_KEY")).toContain("preview");
    expect(stateOf(stdout, "CHANGED_KEY")).toBe("different");
    expect(stateOf(stdout, "LOST_KEY")).not.toBe("not-in-use");
  });

  test("-o json includes inUse: false on that slot alone", async () => {
    const seen = await dz("preview", "web", "-o", "json");
    expect(parseJson(seen.stdout)).toEqual(unused);
    const set = await dz("set", "web", "platform", "-o", "json");
    expect(parseJson(set.stdout)).toEqual(switched);
  });

  test("an answer parses with and without inUse", () => {
    expect(settingsSourcePreviewSchema.parse(unused)).toEqual(unused);
    expect(settingsSourcePreviewSchema.parse(COMPARISON)).toEqual(COMPARISON);
  });
});

describe("usage errors exit 2 and send nothing", () => {
  const cases: [string, string[]][] = [
    ["an unknown source to set", ["set", "web", "envoy"]],
    ["no source to set", ["set", "web"]],
    ["an unknown source to preview", ["preview", "web", "envoy"]],
    ["no site", ["show"]],
    ["--accept without a key", ["set", "web", "platform", "--accept", "KEY"]],
    [
      "--accept with an empty environment",
      ["set", "web", "platform", "--accept", ":KEY"],
    ],
    [
      "--accept with an empty key",
      ["set", "web", "platform", "--accept", "production:"],
    ],
    [
      "one malformed --accept among good ones",
      [
        "set",
        "web",
        "platform",
        "--accept",
        "production:KEY",
        "--accept",
        "KEY",
      ],
    ],
  ];
  for (const [label, args] of cases) {
    test(label, async () => {
      expect((await dz(...args)).exitCode).toBe(2);
      expect(api.apiRequests()).toHaveLength(0);
    });
  }
});
