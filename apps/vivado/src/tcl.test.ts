import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shellWord, tclList, tclWord } from "./tcl";

const tclsh = Bun.which("tclsh");
const dir = mkdtempSync(join(tmpdir(), "vivado-tcl-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(argv: string[]): string {
  const result = Bun.spawnSync(argv, { cwd: dir, timeout: 30_000 });
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
  return result.stdout.toString();
}

/** Evaluates a script with real Tcl. `words` prints each argument it received, hex encoded, one call per line. */
function evaluate(body: string): string[][] {
  const script = join(dir, "script.tcl");
  writeFileSync(
    script,
    `proc words args {
  set out {}
  foreach word $args {
    binary scan [encoding convertto utf-8 $word] H* hex
    lappend out "x$hex"
  }
  puts [join $out ,]
}
${body}`,
  );
  const out = run([tclsh ?? "tclsh", "-encoding", "utf-8", script]);
  return out
    .trimEnd()
    .split("\n")
    .map((line) =>
      line === ""
        ? []
        : line
            .split(",")
            .map((word) => Buffer.from(word.slice(1), "hex").toString("utf8")),
    );
}

/** Every string of up to three characters over an alphabet. */
function combinations(alphabet: readonly string[]): string[] {
  const out = [""];
  let last = [""];
  for (let length = 1; length <= 3; length++) {
    last = last.flatMap((head) => alphabet.map((char) => head + char));
    out.push(...last);
  }
  return out;
}

const HOSTILE = [
  "",
  "plain",
  "rtl/top.v",
  "[exec touch x]",
  "a[exec id].v",
  "$env(HOME)",
  "x$(id).v",
  "two words",
  "tab\there",
  "line\nbreak",
  'say "hi"',
  '"',
  "a;exit",
  "# not a comment",
  "{",
  "}",
  "}{",
  "{balanced}",
  "{*}{a b}",
  "} ; exec touch x ; {",
  "back\\slash",
  "ends in backslash\\",
  "\\",
  "\\n",
  "\\{",
  "\\\n",
  " leading and trailing ",
  "ação é 日本",
];

describe.skipIf(tclsh === null)("tclWord through a real Tcl", () => {
  for (const value of HOSTILE) {
    test(`${JSON.stringify(value)} comes back as one identical word`, () => {
      expect(evaluate(`words ${tclWord(value)}`)).toEqual([[value]]);
    });
  }

  test("keeps its neighbours separate", () => {
    const line = `words before ${tclWord("a b; [c]")} ${tclWord("")} after`;
    expect(evaluate(line)).toEqual([["before", "a b; [c]", "", "after"]]);
  });

  test("does not run a command substitution", () => {
    evaluate(`words ${tclWord("[exec touch x]")}`);
    evaluate(`words ${tclWord("};exec touch x;{")}`);
    expect(existsSync(join(dir, "x"))).toBe(false);
  });

  test("does not read a variable that exists", () => {
    const line = `set secret leaked\nwords ${tclWord("$secret")} ${tclWord("\\$secret")}`;
    expect(evaluate(line)).toEqual([["$secret", "\\$secret"]]);
  });

  test("round-trips every short combination of special characters", () => {
    const values = combinations([...'[]$";#{}\\ \ta']);
    const lines = values.map((value) => `words ${tclWord(value)}`).join("\n");
    expect(evaluate(lines)).toEqual(values.map((value) => [value]));
  });
});

describe.skipIf(tclsh === null)("tclList through a real Tcl", () => {
  /** Expands the list, so each element becomes an argument. */
  const elements = (values: readonly string[]) =>
    evaluate(`words {*}${tclList(values)}`)[0];

  test("builds a list of the same elements, in order", () => {
    expect(elements(["b.v", "a.v", "c.v"])).toEqual(["b.v", "a.v", "c.v"]);
  });

  test("keeps hostile and empty elements whole", () => {
    expect(elements(HOSTILE)).toEqual(HOSTILE);
  });

  test("is a single word of the command it is used in", () => {
    expect(evaluate(`words ${tclList(["a", "b"])} end`)).toEqual([
      ["a b", "end"],
    ]);
  });

  test("no values give the empty list", () => {
    expect(evaluate(`words [llength ${tclList([])}]`)).toEqual([["0"]]);
  });
});

test("tclList is a command substitution", () => {
  expect(tclList(["a", "b"])).toMatch(/^\[.*\]$/s);
});

describe("shellWord through sh", () => {
  const roundTrip = (values: readonly string[]) => {
    const command = `printf '<%s>\\0' ${values.map(shellWord).join(" ")}`;
    return run(["sh", "-c", command]).split("\0").slice(0, -1);
  };

  const values = [
    ...HOSTILE,
    "it's",
    "'",
    "''",
    "'; touch x; '",
    "$(touch x)",
    "`touch x`",
    "$HOME",
    "*",
    "~",
    "a && b | c > d",
    "-n",
    "!!",
  ];

  for (const value of values) {
    test(`${JSON.stringify(value)} comes back as one identical word`, () => {
      expect(roundTrip([value])).toEqual([`<${value}>`]);
    });
  }

  test("keeps several words apart", () => {
    expect(roundTrip(values)).toEqual(values.map((value) => `<${value}>`));
  });

  test("runs nothing", () => {
    roundTrip(["$(touch x)", "`touch x`", "'; touch x; '", "'$(touch x)'"]);
    expect(existsSync(join(dir, "x"))).toBe(false);
  });

  test("round-trips every short combination of special characters", () => {
    const hostile = combinations([..."'\"$`\\ \n*(a"]);
    expect(roundTrip(hostile)).toEqual(hostile.map((value) => `<${value}>`));
  });
});
