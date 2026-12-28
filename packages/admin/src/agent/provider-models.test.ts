import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type {
  AiProvidersResponse,
  AiSubscriptionsResponse,
  LlmCatalogModel,
  LlmModelsResponse,
} from "@repo/schemas";
import { createAdminClient } from "../client";
import {
  getAgentModelCatalog,
  getLocalModels,
  reconcileAgentModel,
  supportedAgentTools,
  unsupportedAgentTools,
} from "./provider-models";

const gateway: LlmModelsResponse = {
  models: [
    {
      id: "example/gateway-model",
      name: "Gateway model",
      creator: "example",
      tags: ["tool-use"],
    },
  ],
  stale: false,
  fetchedAt: "2026-11-17T12:00:00Z",
};

const localModels: LlmCatalogModel[] = [
  {
    id: "local/qwen4-35b",
    name: "qwen4-35b",
    creator: "local",
    contextWindow: 65_536,
    tags: ["tool-use"],
  },
  {
    id: "local/org/small-model",
    name: "org/small-model",
    creator: "local",
    contextWindow: 8_192,
    tags: ["tool-use"],
  },
];

function fixture({
  local = [],
  failing = [],
}: {
  local?: LlmCatalogModel[];
  failing?: string[];
} = {}) {
  const status: AiSubscriptionsResponse = {
    activeProvider: "gateway",
    chatgpt: { configured: true, model: "account-model", hostId: "test-host" },
    claude: { configured: true, model: "claude-haiku-5-5" },
  };
  const providers: AiProvidersResponse = {
    activeProvider: "gateway",
    providers: [
      {
        provider: "gateway",
        connected: true,
        defaultModel: null,
        models: gateway.models,
        stale: false,
      },
      {
        provider: "claude-code",
        connected: true,
        defaultModel: "claude-code/claude-haiku-5-5",
        stale: false,
        models: [
          {
            id: "claude-code/claude-opus-5-5",
            name: "Opus 5.5",
            creator: "Claude plan",
            tags: ["tool-use", "reasoning"],
          },
          {
            id: "claude-code/claude-haiku-5-5",
            name: "Haiku 5.5",
            creator: "Claude plan",
            tags: ["tool-use"],
          },
        ],
      },
      {
        provider: "chatgpt",
        connected: true,
        defaultModel: "chatgpt/account-model",
        stale: false,
        models: [
          {
            id: "chatgpt/account-model",
            name: "Account model",
            creator: "ChatGPT plan",
            tags: ["tool-use", "web-search"],
          },
        ],
      },
    ],
  };
  const paths: string[] = [];
  const client = createAdminClient({
    baseUrl: "https://dashboard.example/api/admin",
    headers: () => ({ Authorization: "Bearer desktop-session" }),
    fetchImpl: async (url) => {
      const path = new URL(String(url)).pathname.split("/").at(-1)!;
      paths.push(path);
      if (failing.includes(path))
        return Response.json({ error: `${path} failed` }, { status: 500 });
      if (path === "local-models") return Response.json({ models: local });
      return Response.json(
        path === "ai-subscriptions"
          ? status
          : path === "providers"
            ? providers
            : gateway,
      );
    },
  });
  return { status, providers, paths, client };
}

describe("agent provider model selection", () => {
  test("switching providers lands on each provider's saved model", async () => {
    const { status, client } = fixture();
    let current: string | null = "example/gateway-model";
    for (const [provider, expected] of [
      ["gateway", "example/gateway-model"],
      ["chatgpt", "chatgpt/account-model"],
      ["claude-code", "claude-code/claude-haiku-5-5"],
      ["gateway", "example/gateway-model"],
    ] as const) {
      status.activeProvider = provider;
      const result = await getAgentModelCatalog(client);
      current = reconcileAgentModel(
        current,
        "example/gateway-model",
        result.models,
        result.defaultModel,
      );
      expect(current).toBe(expected);
    }
  });

  test("lists every model the Claude account offers", async () => {
    const { status, client } = fixture();
    status.activeProvider = "claude-code";
    const result = await getAgentModelCatalog(client);
    expect(result.models.map((model) => model.id)).toEqual([
      "claude-code/claude-opus-5-5",
      "claude-code/claude-haiku-5-5",
    ]);
    expect(
      reconcileAgentModel(
        "claude-code/claude-opus-5-5",
        null,
        result.models,
        result.defaultModel,
      ),
    ).toBe("claude-code/claude-opus-5-5");
  });

  test("keeps the saved model when listing fails", async () => {
    const { status, providers, client } = fixture();
    status.activeProvider = "claude-code";
    const claude = providers.providers[1]!;
    claude.models = [];
    claude.error = "Could not list Claude models";
    const result = await getAgentModelCatalog(client);
    expect(result.models.map((model) => model.id)).toEqual([
      "claude-code/claude-haiku-5-5",
    ]);
    expect(result.stale).toBe(true);
  });

  test("disconnected subscriptions fail without falling back to Gateway", async () => {
    const { status, paths, client } = fixture();
    status.activeProvider = "chatgpt";
    status.chatgpt.configured = false;
    await expect(getAgentModelCatalog(client)).rejects.toThrow("Reconnect");
    expect(paths).toEqual(["ai-subscriptions"]);
  });
});

describe("local models", () => {
  afterEach(() => {
    setSystemTime();
  });

  test("lists what the local-models endpoint returns", async () => {
    const seen: { method: string; url: string }[] = [];
    const client = createAdminClient({
      baseUrl: "https://dashboard.example/api/admin",
      headers: () => ({ Authorization: "Bearer desktop-session" }),
      fetchImpl: async (input, init) => {
        const request = new Request(input, init);
        seen.push({ method: request.method, url: request.url });
        return Response.json({ models: localModels });
      },
    });
    expect(await getLocalModels(client)).toEqual(localModels);
    expect(seen).toEqual([
      {
        method: "GET",
        url: "https://dashboard.example/api/admin/llm/local-models",
      },
    ]);
  });

  test("an error answer lists nothing", async () => {
    const { client } = fixture({
      local: localModels,
      failing: ["local-models"],
    });
    expect(await getLocalModels(client)).toEqual([]);
  });

  test("an unreachable server lists nothing", async () => {
    const client = createAdminClient({
      baseUrl: "https://dashboard.example/api/admin",
      headers: () => ({ Authorization: "Bearer desktop-session" }),
      fetchImpl: async () => {
        throw new TypeError("fetch failed");
      },
    });
    expect(await getLocalModels(client)).toEqual([]);
  });

  test.each([
    ["gateway", ["example/gateway-model"]],
    ["chatgpt", ["chatgpt/account-model"]],
    [
      "claude-code",
      ["claude-code/claude-opus-5-5", "claude-code/claude-haiku-5-5"],
    ],
  ] as const)("follow the %s models in the catalog", async (provider, own) => {
    const { status, client } = fixture({ local: localModels });
    status.activeProvider = provider;
    const result = await getAgentModelCatalog(client);
    expect(result.models.map((model) => model.id)).toEqual([
      ...own,
      "local/qwen4-35b",
      "local/org/small-model",
    ]);
  });

  test.each(["gateway", "chatgpt", "claude-code"] as const)(
    "leave the %s default model alone",
    async (provider) => {
      const without = fixture();
      const withLocal = fixture({ local: localModels });
      without.status.activeProvider = provider;
      withLocal.status.activeProvider = provider;
      const expected = await getAgentModelCatalog(without.client);
      const actual = await getAgentModelCatalog(withLocal.client);
      expect(actual.defaultModel).toBe(expected.defaultModel);
    },
  );

  test.each(["gateway", "chatgpt", "claude-code"] as const)(
    "a failing local listing leaves the %s catalog intact",
    async (provider) => {
      setSystemTime(new Date("2026-12-28T12:00:00Z"));
      const healthy = fixture();
      const broken = fixture({ failing: ["local-models"] });
      healthy.status.activeProvider = provider;
      broken.status.activeProvider = provider;
      expect(await getAgentModelCatalog(broken.client)).toEqual(
        await getAgentModelCatalog(healthy.client),
      );
    },
  );

  test.each([
    ["gateway", "models"],
    ["chatgpt", "providers"],
    ["claude-code", "providers"],
  ] as const)("do not hide a failing %s provider", async (provider, path) => {
    const { status, client } = fixture({
      local: localModels,
      failing: [path],
    });
    status.activeProvider = provider;
    await expect(getAgentModelCatalog(client)).rejects.toThrow();
  });

  test("a chosen local model survives reconciliation", async () => {
    const { status, client } = fixture({ local: localModels });
    status.activeProvider = "claude-code";
    const result = await getAgentModelCatalog(client);
    expect(
      reconcileAgentModel(
        "local/qwen4-35b",
        null,
        result.models,
        result.defaultModel,
      ),
    ).toBe("local/qwen4-35b");
  });
});

describe("reconciling a local model that is not listed", () => {
  const paid = gateway.models;
  const listings: [string, LlmCatalogModel[]][] = [
    ["empty", []],
    ["paid models only", paid],
  ];

  test.each(listings)("keeps the current one (%s)", (_case, models) => {
    expect(
      reconcileAgentModel(
        "local/qwen4-35b",
        "example/gateway-model",
        models,
        "example/gateway-model",
      ),
    ).toBe("local/qwen4-35b");
  });

  test.each(listings)(
    "keeps a current one whose name has a slash (%s)",
    (_case, models) => {
      expect(
        reconcileAgentModel(
          "local/org/small-model",
          "example/gateway-model",
          models,
        ),
      ).toBe("local/org/small-model");
    },
  );

  test.each(listings)(
    "uses the preferred one when there is no current model (%s)",
    (_case, models) => {
      expect(
        reconcileAgentModel(
          null,
          "local/qwen4-35b",
          models,
          "example/gateway-model",
        ),
      ).toBe("local/qwen4-35b");
    },
  );

  test.each(listings)(
    "uses the provider default when nothing else is set (%s)",
    (_case, models) => {
      expect(reconcileAgentModel(null, null, models, "local/qwen4-35b")).toBe(
        "local/qwen4-35b",
      );
    },
  );

  test.each(listings)(
    "an unlisted paid current model falls through to a local preferred one (%s)",
    (_case, models) => {
      expect(
        reconcileAgentModel("example/retired", "local/qwen4-35b", models),
      ).toBe("local/qwen4-35b");
    },
  );

  test("unlisted paid current and preferred models fall through to a local default", () => {
    expect(
      reconcileAgentModel(
        "example/retired",
        "example/also-retired",
        paid,
        "local/qwen4-35b",
      ),
    ).toBe("local/qwen4-35b");
  });

  test("a listed current model wins over a local preferred one", () => {
    expect(
      reconcileAgentModel(
        "example/gateway-model",
        "local/qwen4-35b",
        paid,
        "local/org/small-model",
      ),
    ).toBe("example/gateway-model");
  });

  test("a listed preferred model wins over a local default", () => {
    expect(
      reconcileAgentModel(
        "example/retired",
        "example/gateway-model",
        paid,
        "local/qwen4-35b",
      ),
    ).toBe("example/gateway-model");
  });

  test("the current local model wins over another local preferred one", () => {
    expect(
      reconcileAgentModel("local/qwen4-35b", "local/org/small-model", []),
    ).toBe("local/qwen4-35b");
  });

  test.each(["localhost/qwen4-35b", "example/local/qwen4-35b"])(
    "%s is not a local id and falls through",
    (current) => {
      expect(reconcileAgentModel(current, "example/gateway-model", paid)).toBe(
        "example/gateway-model",
      );
    },
  );
});

describe("agent tool support", () => {
  const tools = { webSearch: true, webFetch: true, thinkLonger: true };

  test("Gateway models keep every tool", () => {
    expect(
      supportedAgentTools(
        tools,
        unsupportedAgentTools("example/gateway-model", gateway.models),
      ),
    ).toEqual(tools);
  });

  test("a Claude model without web search is not incompatible, the toggle drops", () => {
    const models = fixture().providers.providers[1]!.models;
    expect(
      supportedAgentTools(
        tools,
        unsupportedAgentTools("claude-code/claude-haiku-5-5", models),
      ),
    ).toEqual({ webSearch: false, webFetch: false, thinkLonger: false });
    expect(
      supportedAgentTools(
        tools,
        unsupportedAgentTools("claude-code/claude-opus-5-5", models),
      ),
    ).toEqual({ webSearch: false, webFetch: false, thinkLonger: true });
  });

  test("ChatGPT keeps web search only", () => {
    const models = fixture().providers.providers[2]!.models;
    expect(
      supportedAgentTools(
        tools,
        unsupportedAgentTools("chatgpt/account-model", models),
      ),
    ).toEqual({ webSearch: true, webFetch: false, thinkLonger: false });
  });

  test.each([
    ["listed", localModels],
    ["not listed", gateway.models],
  ])(
    "a local model that is %s has no web or thinking tools",
    (_case, models) => {
      expect(
        [...unsupportedAgentTools("local/qwen4-35b", models)].sort(),
      ).toEqual(["thinkLonger", "webFetch", "webSearch"]);
    },
  );
});
