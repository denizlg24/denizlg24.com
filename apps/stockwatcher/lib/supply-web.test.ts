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
    const { results, errors } = searchResults(steps);
    expect(results.map((item) => item.url)).toEqual([
      "https://a.example/1",
      "https://a.example/2",
    ]);
    expect(errors).toEqual(["rate_limit"]);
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
    expect(normalizeName("ASML Holding N.V.")).toBe(
      normalizeName("ASML HOLDING NV"),
    );
    expect(normalizeName("Banco Santander, S.A.")).toBe("banco santander");
    expect(normalizeName("Taiwan Semiconductor Manufacturing Co., Ltd.")).toBe(
      "taiwan semiconductor manufacturing",
    );
  });

  test("requires the whole company name, at word boundaries", () => {
    const foods = result(
      "https://x",
      "Acme Foods signed a supply deal with Globex.",
    );
    expect(evidence(foods, "Acme Robotics")).toBeNull();
    expect(evidence(foods, "Acme Foods")).not.toBeNull();
    const lg = result(
      "https://y",
      "Samsung and LG Electronics buy its panels.",
    );
    expect(evidence(lg, "LG Electronics")).toBe(
      "Samsung and LG Electronics buy its panels.",
    );
  });

  test("cuts a long sentence around the name", () => {
    const long = `${"word ".repeat(120)}and finally Carl Zeiss makes the optics ${"tail ".repeat(40)}.`;
    const quote = evidence(result("https://z", long), "Carl Zeiss");
    expect(quote).toContain("Carl Zeiss");
    expect((quote ?? "").length).toBeLessThanOrEqual(322);
  });
});
