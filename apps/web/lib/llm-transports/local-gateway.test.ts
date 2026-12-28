import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { llmCatalogModelSchema } from "@repo/schemas";
import { generateText } from "ai";
import { LlmConfigurationError, LlmTransportError } from "@/lib/llm-errors";
import {
  listLocalModels,
  localContextWindow,
  localLanguageModel,
} from "./local-gateway";

const KEY = "synthetic-gateway-key";
const originalFetch = globalThis.fetch;
const originalKey = process.env.LLM_GATEWAY_API_KEY;
const originalUrl = process.env.LLM_GATEWAY_URL;

let requests: Request[] = [];

function stubFetch(respond: () => Response) {
  globalThis.fetch = Object.assign(
    async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      requests.push(new Request(input, init));
      return respond();
    },
    { preconnect: originalFetch.preconnect },
  );
}

interface UpstreamModel {
  id: string;
  object: "model";
  created: number;
  owned_by: string;
  context_length?: number;
}

const upstreamModel = (
  id: string,
  extra: Partial<UpstreamModel> = {},
): UpstreamModel => ({
  id,
  object: "model",
  created: 1_766_448_000,
  owned_by: "deniz",
  ...extra,
});

const upstreamList = (...data: UpstreamModel[]) =>
  Response.json({ object: "list", data });

function restoreEnv(
  name: "LLM_GATEWAY_API_KEY" | "LLM_GATEWAY_URL",
  value: string | undefined,
) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected a rejection");
}

beforeEach(() => {
  requests = [];
  process.env.LLM_GATEWAY_API_KEY = KEY;
  delete process.env.LLM_GATEWAY_URL;
  stubFetch(() => upstreamList());
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  restoreEnv("LLM_GATEWAY_API_KEY", originalKey);
  restoreEnv("LLM_GATEWAY_URL", originalUrl);
});

describe("without a gateway key", () => {
  test.each([
    ["unset", undefined],
    ["empty", ""],
    ["whitespace", "   "],
  ])("an %s key lists nothing and makes no request", async (_case, key) => {
    restoreEnv("LLM_GATEWAY_API_KEY", key);
    stubFetch(() => upstreamList(upstreamModel("qwen4-35b")));
    expect(await listLocalModels()).toEqual([]);
    expect(requests).toHaveLength(0);
  });

  test.each([
    ["unset", undefined],
    ["empty", ""],
    ["whitespace", "   "],
  ])("an %s key makes a language model a configuration error", (_case, key) => {
    restoreEnv("LLM_GATEWAY_API_KEY", key);
    expect(() => localLanguageModel("qwen4-35b")).toThrow(
      LlmConfigurationError,
    );
    expect(requests).toHaveLength(0);
  });
});

describe("listing local models", () => {
  test("asks the default gateway with the bearer key", async () => {
    await listLocalModels();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
    expect(requests[0]?.url).toBe("https://llms.denizlg24.com/v1/models");
    expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
  });

  test.each(["https://gateway.example", "https://gateway.example/"])(
    "asks %s without doubling the slash",
    async (url) => {
      process.env.LLM_GATEWAY_URL = url;
      await listLocalModels();
      expect(requests.map((request) => request.url)).toEqual([
        "https://gateway.example/v1/models",
      ]);
    },
  );

  test("reads the configuration on every call", async () => {
    process.env.LLM_GATEWAY_URL = "https://first.example";
    await listLocalModels();
    process.env.LLM_GATEWAY_URL = "https://second.example";
    process.env.LLM_GATEWAY_API_KEY = "rotated-key";
    await listLocalModels();
    expect(
      requests.map((request) => [
        request.url,
        request.headers.get("authorization"),
      ]),
    ).toEqual([
      ["https://first.example/v1/models", `Bearer ${KEY}`],
      ["https://second.example/v1/models", "Bearer rotated-key"],
    ]);
  });

  test("turns each upstream model into a local catalog entry, in order", async () => {
    stubFetch(() =>
      upstreamList(
        upstreamModel("qwen4-35b", { context_length: 65_536 }),
        upstreamModel("org/small-model", { context_length: 8_192 }),
      ),
    );
    const models = await listLocalModels();
    expect(
      models.map(({ id, name, creator, contextWindow }) => ({
        id,
        name,
        creator,
        contextWindow,
      })),
    ).toEqual([
      {
        id: "local/qwen4-35b",
        name: "qwen4-35b",
        creator: "local",
        contextWindow: 65_536,
      },
      {
        id: "local/org/small-model",
        name: "org/small-model",
        creator: "local",
        contextWindow: 8_192,
      },
    ]);
    for (const model of models) {
      expect(llmCatalogModelSchema.safeParse(model).success).toBe(true);
      expect(model.tags).toContain("tool-use");
    }
  });

  test("gives a model without a context length a positive window", async () => {
    stubFetch(() => upstreamList(upstreamModel("qwen4-35b")));
    const [model] = await listLocalModels();
    expect(model?.contextWindow).toBeNumber();
    expect(model?.contextWindow).toBeGreaterThan(0);
  });

  test("carries no pricing", async () => {
    stubFetch(() => upstreamList(upstreamModel("qwen4-35b")));
    const [model] = await listLocalModels();
    expect(model?.id).toBe("local/qwen4-35b");
    expect(model?.pricing).toBeUndefined();
  });

  test("an empty upstream list is an empty catalog", async () => {
    expect(await listLocalModels()).toEqual([]);
    expect(requests).toHaveLength(1);
  });

  test.each([401, 404, 429, 500, 503])(
    "a %d answer rejects with that status",
    async (status) => {
      stubFetch(() => Response.json({ error: { message: "no" } }, { status }));
      const error = await rejection(listLocalModels());
      expect(error).toBeInstanceOf(LlmTransportError);
      expect(error).toHaveProperty("status", status);
    },
  );

  test("a failed answer rejects even when its body is a valid list", async () => {
    stubFetch(() =>
      Response.json(
        { object: "list", data: [upstreamModel("qwen4-35b")] },
        { status: 502 },
      ),
    );
    const error = await rejection(listLocalModels());
    expect(error).toBeInstanceOf(LlmTransportError);
    expect(error).toHaveProperty("status", 502);
  });

  test.each([
    ["no data", { object: "list" }],
    ["data that is not a list", { object: "list", data: {} }],
    ["a model without an id", { object: "list", data: [{ object: "model" }] }],
    ["a bare array", [upstreamModel("qwen4-35b")]],
    ["null", null],
  ])("a body with %s rejects", async (_case, body) => {
    stubFetch(() => Response.json(body));
    expect(await rejection(listLocalModels())).toBeInstanceOf(Error);
  });

  test("a body that is not JSON rejects", async () => {
    stubFetch(() => new Response("<html>Bad gateway</html>"));
    expect(await rejection(listLocalModels())).toBeInstanceOf(Error);
  });
});

describe("a local model's context window", () => {
  const FALLBACK = 131_072;
  const listed = upstreamModel("qwen4-35b", { context_length: 8_192 });

  test.each([
    ["qwen4-35b", 65_536],
    ["org/small-model", 8_192],
  ])("is what the gateway lists for %s", async (name, expected) => {
    stubFetch(() =>
      upstreamList(
        upstreamModel("qwen4-35b", { context_length: 65_536 }),
        upstreamModel("org/small-model", { context_length: 8_192 }),
      ),
    );
    expect(await localContextWindow(name)).toBe(expected);
  });

  test("falls back when the model is not listed", async () => {
    stubFetch(() => upstreamList(listed));
    expect(await localContextWindow("other-model")).toBe(FALLBACK);
  });

  test("falls back when nothing is listed", async () => {
    expect(await localContextWindow("qwen4-35b")).toBe(FALLBACK);
  });

  test("falls back when the listed model has no context length", async () => {
    stubFetch(() =>
      upstreamList(
        upstreamModel("qwen4-35b"),
        upstreamModel("org/small-model", { context_length: 8_192 }),
      ),
    );
    expect(await localContextWindow("qwen4-35b")).toBe(FALLBACK);
  });

  test("falls back when the gateway is unreachable", async () => {
    stubFetch(() => {
      throw new TypeError("fetch failed");
    });
    expect(await localContextWindow("qwen4-35b")).toBe(FALLBACK);
  });

  test.each([401, 404, 429, 500, 503])(
    "falls back on a %d answer, even with a valid list in it",
    async (status) => {
      stubFetch(() =>
        Response.json({ object: "list", data: [listed] }, { status }),
      );
      expect(await localContextWindow("qwen4-35b")).toBe(FALLBACK);
    },
  );

  test.each([
    ["no data", { object: "list" }],
    ["data that is not a list", { object: "list", data: {} }],
    ["a bare array", [listed]],
    ["null", null],
    [
      "a context length that is not a number",
      { object: "list", data: [{ ...listed, context_length: "8192" }] },
    ],
  ])("falls back on a body with %s", async (_case, body) => {
    stubFetch(() => Response.json(body));
    expect(await localContextWindow("qwen4-35b")).toBe(FALLBACK);
  });

  test("falls back on a body that is not JSON", async () => {
    stubFetch(() => new Response("<html>Bad gateway</html>"));
    expect(await localContextWindow("qwen4-35b")).toBe(FALLBACK);
  });

  test.each([
    ["unset", undefined],
    ["empty", ""],
    ["whitespace", "   "],
  ])("falls back when the key is %s", async (_case, key) => {
    restoreEnv("LLM_GATEWAY_API_KEY", key);
    stubFetch(() => upstreamList(listed));
    expect(await localContextWindow("qwen4-35b")).toBe(FALLBACK);
  });
});

describe("generating with a local model", () => {
  async function capture(): Promise<Request> {
    stubFetch(() =>
      Response.json({ error: { message: "stub" } }, { status: 500 }),
    );
    await rejection(
      generateText({
        model: localLanguageModel("qwen4-35b"),
        prompt: "Hello",
        maxRetries: 0,
      }),
    );
    expect(requests).toHaveLength(1);
    const [request] = requests;
    if (!request) throw new Error("No request was sent");
    return request;
  }

  test("sends the request to the default gateway with the bearer key", async () => {
    const request = await capture();
    expect(request.method).toBe("POST");
    expect(new URL(request.url).origin).toBe("https://llms.denizlg24.com");
    expect(request.headers.get("authorization")).toBe(`Bearer ${KEY}`);
  });

  test.each(["https://gateway.example", "https://gateway.example/"])(
    "sends the request to %s when configured",
    async (url) => {
      process.env.LLM_GATEWAY_URL = url;
      const request = await capture();
      const target = new URL(request.url);
      expect(target.origin).toBe("https://gateway.example");
      expect(target.pathname).not.toContain("//");
      expect(request.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    },
  );

  test("names the upstream model, without the local prefix", async () => {
    const request = await capture();
    expect(await request.json()).toHaveProperty("model", "qwen4-35b");
  });
});
