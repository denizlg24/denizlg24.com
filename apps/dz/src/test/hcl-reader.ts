/**
 * A reader for the HCL subset generated configuration uses: blocks,
 * attributes, quoted strings, numbers, bools, null, traversals (`var.x`
 * included), lists, object constructors and plain function calls such as
 * `merge(a, { ... })` or `map(string)`. Written independently of the exporter
 * so tests check what the text means rather than how it happens to be laid
 * out. Anything outside the subset (index expressions, heredocs, operators)
 * throws.
 */

export type HclValue =
  | { kind: "string"; value: string; raw: string; interpolates: boolean }
  | { kind: "number"; value: number }
  | { kind: "bool"; value: boolean }
  | { kind: "null" }
  | { kind: "ref"; path: string }
  | { kind: "list"; items: HclValue[] }
  | { kind: "call"; name: string; args: HclValue[] }
  | { kind: "object"; entries: Map<string, HclValue> };

export interface HclBlock {
  type: string;
  labels: string[];
  body: HclBody;
}

export interface HclBody {
  attributes: Map<string, HclValue>;
  blocks: HclBlock[];
}

const IDENT_START = /[A-Za-z_]/;
const IDENT_PART = /[A-Za-z0-9_-]/;

class Reader {
  private pos = 0;

  constructor(private readonly text: string) {}

  fail(message: string): never {
    const before = this.text.slice(0, this.pos);
    const line = before.split("\n").length;
    throw new Error(
      `HCL ${message} at line ${line}: ${JSON.stringify(this.text.slice(this.pos, this.pos + 40))}`,
    );
  }

  private peek(offset = 0): string {
    return this.text[this.pos + offset] ?? "";
  }

  get done(): boolean {
    return this.pos >= this.text.length;
  }

  /** Skips whitespace, newlines and every comment form. */
  skip(): void {
    for (;;) {
      const c = this.peek();
      if (c === " " || c === "\t" || c === "\r" || c === "\n" || c === ",") {
        this.pos++;
      } else if (c === "#" || (c === "/" && this.peek(1) === "/")) {
        while (!this.done && this.peek() !== "\n") this.pos++;
      } else if (c === "/" && this.peek(1) === "*") {
        const end = this.text.indexOf("*/", this.pos + 2);
        if (end < 0) this.fail("unterminated comment");
        this.pos = end + 2;
      } else {
        return;
      }
    }
  }

  private expect(char: string): void {
    this.skip();
    if (this.peek() !== char) this.fail(`expected ${char}`);
    this.pos++;
  }

  private ident(): string {
    this.skip();
    if (!IDENT_START.test(this.peek())) this.fail("expected identifier");
    const start = this.pos;
    while (IDENT_PART.test(this.peek())) this.pos++;
    return this.text.slice(start, this.pos);
  }

  private string(): Extract<HclValue, { kind: "string" }> {
    this.expect('"');
    const start = this.pos;
    let value = "";
    let interpolates = false;
    for (;;) {
      const c = this.peek();
      if (c === "") this.fail("unterminated string");
      if (c === "\n") this.fail("newline in string");
      if (c === '"') break;
      if (c === "\\") {
        const next = this.peek(1);
        const simple: Record<string, string> = {
          n: "\n",
          r: "\r",
          t: "\t",
          '"': '"',
          "\\": "\\",
        };
        const mapped = simple[next];
        if (mapped !== undefined) {
          value += mapped;
          this.pos += 2;
          continue;
        }
        if (next === "u") {
          value += String.fromCharCode(
            Number.parseInt(this.text.slice(this.pos + 2, this.pos + 6), 16),
          );
          this.pos += 6;
          continue;
        }
        this.fail(`unknown escape \\${next}`);
      }
      if (c === "$" && this.peek(1) === "$" && this.peek(2) === "{") {
        value += "${";
        this.pos += 3;
        continue;
      }
      if (c === "%" && this.peek(1) === "%" && this.peek(2) === "{") {
        value += "%{";
        this.pos += 3;
        continue;
      }
      if ((c === "$" || c === "%") && this.peek(1) === "{") {
        interpolates = true;
      }
      value += c;
      this.pos++;
    }
    const raw = this.text.slice(start, this.pos);
    this.pos++;
    return { kind: "string", value, raw, interpolates };
  }

  private value(): HclValue {
    this.skip();
    const c = this.peek();
    if (c === '"') return this.string();
    if (c === "<") this.fail("heredocs are outside the subset");
    if (c === "[") {
      this.pos++;
      const items: HclValue[] = [];
      for (;;) {
        this.skip();
        if (this.peek() === "]") {
          this.pos++;
          return { kind: "list", items };
        }
        items.push(this.value());
      }
    }
    if (c === "{") {
      this.pos++;
      const entries = new Map<string, HclValue>();
      for (;;) {
        this.skip();
        if (this.peek() === "}") {
          this.pos++;
          return { kind: "object", entries };
        }
        const key = this.peek() === '"' ? this.string().value : this.ident();
        this.skip();
        if (this.peek() !== "=" && this.peek() !== ":") {
          this.fail("expected = or : in object");
        }
        this.pos++;
        if (entries.has(key)) this.fail(`duplicate object key ${key}`);
        entries.set(key, this.value());
      }
    }
    if (c === "-" || /[0-9]/.test(c)) {
      const start = this.pos;
      this.pos++;
      while (/[0-9.eE+-]/.test(this.peek())) this.pos++;
      const value = Number(this.text.slice(start, this.pos));
      if (Number.isNaN(value)) this.fail("bad number");
      return { kind: "number", value };
    }
    if (IDENT_START.test(c)) {
      const start = this.pos;
      while (/[A-Za-z0-9_.-]/.test(this.peek())) this.pos++;
      const path = this.text.slice(start, this.pos);
      if (this.peek() === "(") {
        if (path.includes(".")) this.fail("method-style calls are invalid");
        this.pos++;
        const args: HclValue[] = [];
        for (;;) {
          this.skip();
          if (this.peek() === ")") {
            this.pos++;
            return { kind: "call", name: path, args };
          }
          args.push(this.value());
        }
      }
      if (this.peek() === "[") {
        this.fail("index expressions are outside the subset");
      }
      if (path === "true" || path === "false") {
        return { kind: "bool", value: path === "true" };
      }
      if (path === "null") return { kind: "null" };
      return { kind: "ref", path };
    }
    this.fail("unexpected character");
  }

  body(closing: boolean): HclBody {
    const attributes = new Map<string, HclValue>();
    const blocks: HclBlock[] = [];
    for (;;) {
      this.skip();
      if (this.done) {
        if (closing) this.fail("unterminated block");
        return { attributes, blocks };
      }
      if (this.peek() === "}") {
        if (!closing) this.fail("unexpected }");
        this.pos++;
        return { attributes, blocks };
      }
      const name = this.ident();
      this.skip();
      if (this.peek() === "=") {
        this.pos++;
        if (attributes.has(name)) this.fail(`duplicate attribute ${name}`);
        attributes.set(name, this.value());
        continue;
      }
      const labels: string[] = [];
      for (;;) {
        this.skip();
        if (this.peek() === '"') {
          labels.push(this.string().value);
        } else if (IDENT_START.test(this.peek())) {
          labels.push(this.ident());
        } else {
          break;
        }
      }
      this.expect("{");
      blocks.push({ type: name, labels, body: this.body(true) });
    }
  }
}

export function parseHcl(text: string): HclBody {
  return new Reader(text).body(false);
}

/** The comment lines a file opens with, before its first block. */
export function leadingComment(text: string): string {
  const lines: string[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    if (trimmed.startsWith("#") || trimmed.startsWith("//")) {
      lines.push(trimmed);
      continue;
    }
    break;
  }
  return lines.join("\n");
}

export function resourceBlocks(body: HclBody, type?: string): HclBlock[] {
  return body.blocks.filter(
    (block) =>
      block.type === "resource" &&
      (type === undefined || block.labels[0] === type),
  );
}

export function attribute(block: HclBlock, name: string): HclValue {
  const value = block.body.attributes.get(name);
  if (value === undefined) {
    throw new Error(
      `${block.labels.join(".")} has no attribute ${name}; it has ${[...block.body.attributes.keys()].join(", ")}`,
    );
  }
  return value;
}

export function stringOf(value: HclValue): string {
  if (value.kind !== "string") {
    throw new Error(`expected a string, got ${value.kind}`);
  }
  return value.value;
}

export function refOf(value: HclValue): string {
  if (value.kind !== "ref") {
    throw new Error(`expected a reference, got ${value.kind}`);
  }
  return value.path;
}

/** The arguments of a call to `name`; throws for anything else. */
export function callOf(value: HclValue, name: string): HclValue[] {
  if (value.kind !== "call" || value.name !== name) {
    throw new Error(
      `expected a call to ${name}, got ${value.kind === "call" ? `${value.name}(...)` : value.kind}`,
    );
  }
  return value.args;
}

/**
 * Converts a literal value to plain JSON-like data; references become
 * `ref:<path>`, calls `{ call: <name>, args: [...] }`.
 */
export function plain(value: HclValue): unknown {
  switch (value.kind) {
    case "string":
    case "number":
    case "bool":
      return value.value;
    case "null":
      return null;
    case "ref":
      return `ref:${value.path}`;
    case "list":
      return value.items.map(plain);
    case "call":
      return { call: value.name, args: value.args.map(plain) };
    case "object":
      return Object.fromEntries(
        [...value.entries].map(([key, entry]) => [key, plain(entry)]),
      );
  }
}
