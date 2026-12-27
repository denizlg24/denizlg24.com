import { describe, expect, test } from "bun:test";
import { recognizeKey } from "@/lib/ai/providers";

const mixed = (length: number) => "Ab3dE5gH1jK".repeat(20).slice(0, length);
const hex = (length: number) => "0a1b2c3d4e5f6789".repeat(5).slice(0, length);

describe("recognizeKey", () => {
  test.each([
    ["gateway", `vck_${mixed(56)}`],
    ["anthropic", `sk-ant-api03-${mixed(80)}-${mixed(12)}`],
    ["openai", `sk-proj-${mixed(60)}_${mixed(60)}-${mixed(20)}`],
    ["google", `AIza${mixed(35)}`],
    ["deepseek", `sk-${hex(32)}`],
    ["mistral", mixed(32)],
  ] as const)("a key shaped like %s's is recognised", (provider, key) => {
    expect(recognizeKey(key)).toBe(provider);
  });

  test.each([
    ["nothing", ""],
    ["a sentence", "please use my anthropic key for this project"],
    ["a sentence of 32 characters", "this has thirty-two characters!!"],
    ["a DeepSeek key one short", `sk-${hex(31)}`],
    ["a DeepSeek key one long", `sk-${hex(33)}`],
    ["a DeepSeek key that is not hex", `sk-${"z".repeat(32)}`],
    ["a Mistral key one short", mixed(31)],
    ["a Mistral key one long", mixed(33)],
    ["32 characters with a symbol", `${mixed(31)}!`],
    ["a bare gateway prefix", "vck_"],
    ["a bare Anthropic prefix", "sk-ant-"],
    ["a bare OpenAI prefix", "sk-proj-"],
    ["a bare Google prefix", "AIza"],
    ["a key in the middle of a sentence", `my key is sk-ant-${mixed(80)}`],
  ])("%s is no provider's key", (_, key) => {
    expect(recognizeKey(key)).toBeNull();
  });
});
