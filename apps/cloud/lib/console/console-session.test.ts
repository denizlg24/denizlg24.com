import { describe, expect, test } from "bun:test";
import { ApiError } from "@repo/cloud-ui/api-error";

import {
  type CommandParse,
  canRetry,
  closeReason,
  execSize,
  parseCommand,
  runtimeErrorMessage,
} from "./console-session";

describe("closeReason", () => {
  test("1000 is its reason", () => {
    expect(closeReason(1000, "exited 0")).toBe("exited 0");
  });

  test("1000 without a reason is Closed", () => {
    expect(closeReason(1000)).toBe("Closed");
    expect(closeReason(1000, "")).toBe("Closed");
  });

  test("1011 is its reason", () => {
    expect(closeReason(1011, "exec failed")).toBe("exec failed");
  });

  test("1011 without a reason is Server error", () => {
    expect(closeReason(1011)).toBe("Server error");
    expect(closeReason(1011, "")).toBe("Server error");
  });

  test.each([
    [1001, "Server went away"],
    [1006, "Connection lost"],
    [4403, "Refused"],
    [4404, "Container gone"],
    [4429, "Session limit reached"],
    [4408, "Idle timeout"],
    [4409, "Session time limit"],
    [4413, "Output too fast; dropped"],
  ])("%i is %p whatever the reason says", (code, phrase) => {
    expect(closeReason(code)).toBe(phrase);
    expect(closeReason(code, "something else")).toBe(phrase);
  });

  test("an unknown code is its reason", () => {
    expect(closeReason(4000, "custom")).toBe("custom");
    expect(closeReason(1008, "policy")).toBe("policy");
  });

  test("an unknown code without a reason is Closed (code)", () => {
    expect(closeReason(4000)).toBe("Closed (4000)");
    expect(closeReason(1005, "")).toBe("Closed (1005)");
  });
});

describe("canRetry", () => {
  test.each([4403, 4404])("%i cannot be retried", (code) => {
    expect(canRetry(code)).toBe(false);
  });

  test.each([1000, 1001, 1005, 1006, 1011, 4000, 4408, 4409, 4413, 4429])(
    "%i can be retried",
    (code) => {
      expect(canRetry(code)).toBe(true);
    },
  );
});

function argv(input: string): string[] | null {
  const parsed = parseCommand(input);
  return parsed.ok ? parsed.argv : null;
}

function failure(input: string): string | null {
  const parsed = parseCommand(input);
  return parsed.ok ? null : parsed.error;
}

describe("parseCommand words", () => {
  test("whitespace separates words", () => {
    expect(argv("ls -la /app")).toEqual(["ls", "-la", "/app"]);
  });

  test("runs of spaces and tabs, leading and trailing, separate once", () => {
    expect(argv("  ls \t -la\t\t/app   ")).toEqual(["ls", "-la", "/app"]);
  });

  test("a single word is a one-element argv", () => {
    const expected: CommandParse = { ok: true, argv: ["env"] };
    expect(parseCommand("env")).toEqual(expected);
  });

  test("there is no expansion of any kind", () => {
    expect(argv("echo $HOME ~ * $(id) `id` {a,b} a;b a|b")).toEqual([
      "echo",
      "$HOME",
      "~",
      "*",
      "$(id)",
      "`id`",
      "{a,b}",
      "a;b",
      "a|b",
    ]);
  });
});

describe("parseCommand quoting", () => {
  test("single quotes keep spaces", () => {
    expect(argv("echo 'a b'")).toEqual(["echo", "a b"]);
  });

  test("single quotes are literal, backslashes and double quotes included", () => {
    expect(argv(String.raw`echo 'a\nb' 'say "hi"' 'c\'`)).toEqual([
      "echo",
      String.raw`a\nb`,
      'say "hi"',
      "c\\",
    ]);
  });

  test("double quotes keep spaces and single quotes", () => {
    expect(argv(`echo "a b" "it's"`)).toEqual(["echo", "a b", "it's"]);
  });

  test('double quotes allow \\" and \\\\', () => {
    expect(argv(String.raw`echo "say \"hi\"" "c:\\d"`)).toEqual([
      "echo",
      'say "hi"',
      "c:\\d",
    ]);
  });

  test("inside double quotes a backslash before another character stays", () => {
    expect(argv(String.raw`printf "a\nb"`)).toEqual([
      "printf",
      String.raw`a\nb`,
    ]);
  });

  test("a backslash outside quotes escapes the next character", () => {
    expect(argv(String.raw`touch a\ b \'q\' \\ \"`)).toEqual([
      "touch",
      "a b",
      "'q'",
      "\\",
      '"',
    ]);
  });

  test("adjacent quoted and bare parts join into one word", () => {
    expect(argv(`pre'mid dle'"po st"end`)).toEqual(["premid dlepo stend"]);
  });

  test("a quoted empty string next to text adds nothing", () => {
    expect(argv(`ab''cd ""x`)).toEqual(["abcd", "x"]);
  });

  test("a realistic command", () => {
    expect(
      argv(`sh -c 'psql "$DATABASE_URL" -c "select 1"' --name="web 1"`),
    ).toEqual([
      "sh",
      "-c",
      'psql "$DATABASE_URL" -c "select 1"',
      "--name=web 1",
    ]);
  });
});

describe("parseCommand errors", () => {
  test("a trailing backslash", () => {
    expect(failure("ls \\")).toBe("Trailing backslash");
    expect(failure("ls foo\\")).toBe("Trailing backslash");
  });

  test.each([`echo 'abc`, `echo "abc`, `echo "a\\"`, `'`])(
    "%p has an unclosed quote",
    (input) => {
      expect(failure(input)).toBe("Unclosed quote");
    },
  );

  test.each(["", "   ", "\t \t"])("%p is an empty command", (input) => {
    expect(failure(input)).toBe("Empty command");
  });

  test("32 arguments are accepted", () => {
    const words = Array.from({ length: 32 }, (_, i) => `a${i}`);
    expect(argv(words.join(" "))).toEqual(words);
  });

  test("33 arguments are refused", () => {
    const words = Array.from({ length: 33 }, (_, i) => `a${i}`);
    expect(failure(words.join(" "))).toBe("At most 32 arguments");
  });

  test.each([`echo ''`, `echo ""`, `echo '' x`, `"" ls`])(
    "%p has an empty argument",
    (input) => {
      expect(failure(input)).toBe("Empty argument");
    },
  );

  test("an argument of 1024 characters is accepted", () => {
    const long = "x".repeat(1024);
    expect(argv(`echo ${long}`)).toEqual(["echo", long]);
  });

  test("an argument over 1024 characters is too long", () => {
    expect(failure(`echo ${"x".repeat(1025)}`)).toBe("Argument too long");
  });

  test("argument length counts the unquoted characters", () => {
    const quoted = `'${"y".repeat(1024)}'`;
    expect(argv(`echo ${quoted}`)).toEqual(["echo", "y".repeat(1024)]);
  });
});

describe("execSize", () => {
  test.each([
    [80, 24],
    [20, 5],
    [500, 200],
    [20, 200],
    [500, 5],
  ])("%i x %i is accepted as is", (cols, rows) => {
    expect(execSize(cols, rows)).toEqual({ cols, rows });
  });

  test.each([
    [19, 24],
    [501, 24],
    [80, 4],
    [80, 201],
    [0, 0],
    [-1, 24],
  ])("%i x %i is refused", (cols, rows) => {
    expect(execSize(cols, rows)).toBeNull();
  });
});

describe("runtimeErrorMessage", () => {
  test.each([
    ["DEPLOYMENT_NOT_FOUND", "Not a deployment of this site"],
    ["NO_RUNNING_CONTAINER", "No running container"],
    ["SITE_NOT_FOUND", "Site not found"],
    ["TOO_MANY_TICKETS", "Too many pending sessions; wait a moment"],
    ["DEPLOY_AGENT_UNAVAILABLE", "Deploy agent unreachable"],
    ["DEPLOY_AGENT_NOT_CONFIGURED", "No deploy agent on this host"],
    ["ORIGIN_FORBIDDEN", "Origin refused"],
  ])("API code %s is %p", (code, phrase) => {
    expect(runtimeErrorMessage(new ApiError(code, "server wording", 409))).toBe(
      phrase,
    );
  });

  test("an unknown API code is the error's own message", () => {
    expect(
      runtimeErrorMessage(new ApiError("CONFLICT", "Deployment is busy", 409)),
    ).toBe("Deployment is busy");
  });

  test("a plain Error is its own message", () => {
    expect(runtimeErrorMessage(new Error("socket hang up"))).toBe(
      "socket hang up",
    );
  });
});
