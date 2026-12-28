import { describe, expect, test } from "bun:test";
import {
  localModelId,
  parseLocalModel,
  parseSubscriptionModel,
} from "./ai-connections";

describe("local model ids", () => {
  test("prefixes the model with local/", () => {
    expect(localModelId("qwen4-35b")).toBe("local/qwen4-35b");
  });

  test("reads the model back out of a local id", () => {
    expect(parseLocalModel("local/qwen4-35b")).toBe("qwen4-35b");
  });

  test.each([
    "qwen4-35b",
    "qwen/qwen4-35b",
    "org/family/model:q4",
    "local/nested",
  ])("round-trips %s", (model) => {
    expect(parseLocalModel(localModelId(model))).toBe(model);
  });

  test.each([
    ["another gateway creator", "openai/x"],
    ["a ChatGPT plan model", "chatgpt/x"],
    ["a Claude plan model", "claude-code/x"],
    ["an empty string", ""],
    ["the bare word", "local"],
    ["the prefix with nothing after it", "local/"],
    ["local/ after another provider", "openai/local/x"],
    ["local/ after a leading slash", "/local/x"],
    ["local/ after leading whitespace", " local/x"],
    ["a provider that only ends in local", "mylocal/x"],
    ["a provider that only starts with local", "localhost/x"],
  ])("%s is not a local model", (_case, id) => {
    expect(parseLocalModel(id)).toBeNull();
  });

  test("a local id is not a subscription model", () => {
    expect(parseSubscriptionModel("local/qwen4-35b")).toBeNull();
    expect(parseSubscriptionModel("local/chatgpt/x")).toBeNull();
    expect(parseSubscriptionModel("local/claude-code/x")).toBeNull();
  });
});
