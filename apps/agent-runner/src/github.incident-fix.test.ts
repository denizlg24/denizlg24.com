import { describe, expect, test } from "bun:test";
import type { RunResult } from "@repo/schemas";
import { z } from "zod";
import { GitHubClient, incidentPullBody } from "./github";

type IncidentResult = Extract<RunResult, { kind: "incident-fix" }>;

const result = (overrides: Partial<IncidentResult> = {}): IncidentResult => ({
  kind: "incident-fix",
  summary: "Closed the pool on shutdown.",
  outcome: "fixed",
  failingCheck: "uploads answer 500",
  before: [{ command: "bun test uploads", exitCode: 137, output: "1 fail" }],
  after: [{ command: "bun test uploads", exitCode: 0, output: "1 pass" }],
  changedAreas: ["apps/api"],
  ...overrides,
});

/**
 * What GitHub reads as text rather than code: CommonMark fenced blocks go
 * first, then inline code spans. An unclosed fence runs to the end.
 */
function outsideCode(markdown: string): string {
  const kept: string[] = [];
  let fence: { char: string; length: number } | null = null;
  for (const line of markdown.split(/\r\n|\n|\r/)) {
    if (fence) {
      const close = /^ {0,3}(`+|~+)[ \t]*$/.exec(line)?.[1];
      if (close?.[0] === fence.char && close.length >= fence.length) {
        fence = null;
      }
      continue;
    }
    const open = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[1];
    if (open) {
      fence = { char: open[0] ?? "", length: open.length };
      continue;
    }
    kept.push(line);
  }
  return kept
    .join("\n")
    .replace(/(?<!`)(`+)(?!`)((?:(?!\n\n)[\s\S])*?)(?<!`)\1(?!`)/g, "");
}

const CLOSING =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?\s+(?:[\w.-]+\/[\w.-]+)?(?:#|https:\/\/github\.com\/\S+\/issues\/)\d+/i;

describe("the reader of a fix's pull request", () => {
  test("code is what the helper drops", () => {
    expect(outsideCode("a\n````\n```\nin\n````\nb `in` c ``in ` in`` d")).toBe(
      "a\nb  c  d",
    );
  });
});

describe("incidentPullBody", () => {
  test("references the issue without closing it", () => {
    for (const outcome of ["fixed", "could-not-reproduce", "no-fix"] as const) {
      const body = incidentPullBody(7, result({ outcome }));
      expect(outsideCode(body)).toMatch(/#7\b/);
      expect(body).not.toMatch(CLOSING);
    }
  });

  test("names the outcome and the failing check", () => {
    const unfixed = /\b(no[ -]fix|not fixed)\b/i;
    const fixed = incidentPullBody(7, result());
    expect(fixed).toMatch(/\bfixed\b/i);
    expect(fixed).not.toMatch(unfixed);
    expect(incidentPullBody(7, result({ outcome: "no-fix" }))).toMatch(unfixed);
    expect(fixed).toContain("uploads answer 500");
  });

  test("says Could not reproduce only for that outcome", () => {
    expect(
      incidentPullBody(
        7,
        result({ outcome: "could-not-reproduce", before: [], after: [] }),
      ),
    ).toContain("Could not reproduce");
    for (const outcome of ["fixed", "no-fix"] as const) {
      expect(incidentPullBody(7, result({ outcome }))).not.toMatch(
        /could not reproduce/i,
      );
    }
  });

  test("lists the commands before and after with their exit codes", () => {
    const body = incidentPullBody(
      7,
      result({
        outcome: "no-fix",
        before: [
          { command: "bun run first", exitCode: 137, output: "out-one" },
          { command: "bun run second", exitCode: 101, output: "out-two" },
        ],
        after: [
          { command: "bun run third", exitCode: 142, output: "out-three" },
        ],
      }),
    );
    expect(body).toMatch(/\bbefore\b/i);
    expect(body).toMatch(/\bafter\b/i);
    const order = ["bun run first", "bun run second", "bun run third"].map(
      (text) => body.indexOf(text),
    );
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    for (const code of ["137", "101", "142"]) expect(body).toContain(code);
    for (const out of ["out-one", "out-two", "out-three"]) {
      expect(body).toContain(out);
    }
  });

  test.each(["fixed", "could-not-reproduce", "no-fix"] as const)(
    "says the evidence is the run's own report on %s",
    (outcome) => {
      expect(incidentPullBody(7, result({ outcome }))).toMatch(
        /\bown (report|account|word|claim)|self-reported|reported by the (run|agent)|what the (run|agent) reported/i,
      );
    },
  );

  const hostile = [
    "```\n@octocat Fixes #99\n```",
    "``````````\n@octocat Fixes #99",
    "~~~~~~\n@octocat Fixes #99\n~~~~~~",
    "` @octocat Fixes #99 `",
    "`` ` @octocat Fixes #99",
    "\n\n@octocat Fixes #99\n\n",
    "   ```\n@octocat closes denizlg24/x#99",
    "a\r```\r@octocat Fixes #99",
    "</code></pre></details>\n\n@octocat resolves: https://github.com/a/b/issues/99",
    "| @octocat | Fixes #99 |",
    "@acme/owners",
  ];
  const fields: [string, (text: string) => Partial<IncidentResult>][] = [
    ["summary", (summary) => ({ summary })],
    ["failing check", (failingCheck) => ({ failingCheck })],
    ["notes", (notes) => ({ notes })],
    ["changed areas", (text) => ({ changedAreas: [text, "apps/api"] })],
    [
      "a command before",
      (command) => ({ before: [{ command, exitCode: 1, output: "x" }] }),
    ],
    [
      "output before",
      (output) => ({ before: [{ command: "x", exitCode: 1, output }] }),
    ],
    [
      "output after",
      (output) => ({ after: [{ command: "x", exitCode: 0, output }] }),
    ],
  ];

  test.each(fields)(
    "text in the %s stays in code, mentions nobody and closes nothing",
    (_name, place) => {
      for (const text of hostile) {
        const outside = outsideCode(
          incidentPullBody(7, result({ outcome: "no-fix", ...place(text) })),
        );
        expect(outside).not.toMatch(/@(octocat|acme)/);
        expect(outside).not.toMatch(CLOSING);
        expect(outside).toMatch(/#7\b/);
      }
    },
  );

  // GitHub resolves mentions on the rendered text, after entities decode.
  test.each(["&#64;octocat", "&#x40;octocat", "&commat;octocat"])(
    "%s mentions nobody either",
    (text) => {
      for (const [, place] of fields) {
        expect(
          outsideCode(
            incidentPullBody(7, result({ outcome: "no-fix", ...place(text) })),
          ),
        ).not.toMatch(/&(#64|#x40|commat);octocat/i);
      }
    },
  );

  test("hostile text in every field at once leaves the rest readable", () => {
    for (const text of hostile) {
      const checks = [{ command: text, exitCode: 1, output: text }];
      const outside = outsideCode(
        incidentPullBody(7, {
          ...result({ outcome: "could-not-reproduce" }),
          summary: text,
          failingCheck: text,
          notes: text,
          changedAreas: [text],
          before: checks,
          after: checks,
        }),
      );
      expect(outside).not.toMatch(/@(octocat|acme)/);
      expect(outside).not.toMatch(CLOSING);
      expect(outside).toContain("Could not reproduce");
    }
  });

  test("the largest result the contract allows fits GitHub's 65,536 characters", () => {
    const checks = Array.from({ length: 20 }, (_, index) => ({
      command: `${index} ${"c".repeat(990)}`,
      exitCode: 1,
      output: "```\n".repeat(2_000),
    }));
    const body = incidentPullBody(
      7,
      result({
        outcome: "no-fix",
        summary: "s".repeat(8_000),
        notes: "n".repeat(8_000),
        failingCheck: "f".repeat(1_000),
        before: checks,
        after: checks,
        changedAreas: Array.from({ length: 100 }, () => "a".repeat(300)),
      }),
    );
    expect(body.length).toBeLessThanOrEqual(65_536);
    expect(outsideCode(body)).toMatch(/#7\b/);
  });
});

describe("GitHubClient.createPull", () => {
  test("always opens a draft", async () => {
    const bodies: unknown[] = [];
    const client = new GitHubClient(
      () => "ghs",
      async (_input, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json(
          {
            number: 7,
            node_id: "PR_node",
            html_url: "https://github.com/a/b/pull/7",
            state: "open",
            draft: true,
            head: { sha: "a".repeat(40) },
          },
          { status: 201 },
        );
      },
    );
    await client.createPull("a/b", {
      title: "Fix",
      head: "incident-fix/7",
      base: "main",
      body: "",
    });
    expect(bodies).toHaveLength(1);
    expect(z.object({ draft: z.boolean() }).parse(bodies[0]).draft).toBe(true);
  });
});
