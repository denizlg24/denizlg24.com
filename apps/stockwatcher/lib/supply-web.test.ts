import { describe, expect, test } from "bun:test";
import { evidence, normalizeName, searchResults } from "./supply-web";

const result = (url: string, snippet: string, title = "Article") => ({
  title,
  url,
  snippet,
});

describe("supply chain web helpers", () => {
  test("collects search results from provider-executed tool parts, once per URL", () => {
    const steps = [
      {
        content: [
          { type: "text", text: "searching" },
          {
            type: "tool-result",
            toolName: "webSearch",
            providerExecuted: true,
            output: {
              id: "a",
              results: [
                result("https://a.example/1", "one"),
                result("https://a.example/2", "two"),
              ],
            },
          },
        ],
      },
      {
        content: [
          {
            type: "tool-result",
            output: {
              id: "b",
              results: [result("https://a.example/2", "dup")],
            },
          },
          {
            type: "tool-result",
            output: { error: "rate_limit", message: "x" },
          },
        ],
      },
    ];
    expect(searchResults(steps).map((item) => item.url)).toEqual([
      "https://a.example/1",
      "https://a.example/2",
    ]);
  });

  test("quotes the sentence that names the counterparty, and refuses unnamed ones", () => {
    const item = result(
      "https://news.example",
      "ASML ships EUV systems worldwide. Carl Zeiss SMT is the sole supplier of its optics. Demand rose.",
    );
    expect(evidence(item, "Carl Zeiss")).toBe(
      "Carl Zeiss SMT is the sole supplier of its optics.",
    );
    expect(evidence(item, "Trumpf")).toBeNull();
  });

  test("normalises company suffixes away", () => {
    expect(normalizeName("NVIDIA CORP")).toBe("nvidia");
    expect(normalizeName("Taiwan Semiconductor Manufacturing Co., Ltd.")).toBe(
      "taiwan semiconductor manufacturing",
    );
  });
});
