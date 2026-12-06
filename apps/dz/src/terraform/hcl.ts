import type { TerraformValue } from "./mapping";

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/** `${` and `%{` open interpolation in a quoted template; doubling the sigil escapes it. */
export function hclString(text: string): string {
  const escaped = text
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")
    .replace(/\$\{/g, () => "$${")
    .replace(/%\{/g, () => "%%{");
  return `"${escaped}"`;
}

function key(name: string): string {
  return IDENTIFIER.test(name) ? name : hclString(name);
}

export function hclValue(value: TerraformValue, indent: string): string {
  if (typeof value === "string") return hclString(value);
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return `[\n${value.map((item) => `${inner}${hclValue(item, inner)},`).join("\n")}\n${indent}]`;
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return "{}";
  return `{\n${entries
    .map(([name, item]) => `${inner}${key(name)} = ${hclValue(item, inner)}`)
    .join("\n")}\n${indent}}`;
}

/** A raw HCL expression, such as a resource reference; emitted unquoted. */
export class Expression {
  constructor(readonly text: string) {}
}

export type Attribute = TerraformValue | Expression;

export function hclBlock(
  header: string,
  attributes: Record<string, Attribute>,
  trailer: string[] = [],
): string {
  const lines = Object.entries(attributes).map(
    ([name, value]) =>
      `  ${name} = ${value instanceof Expression ? value.text : hclValue(value, "  ")}`,
  );
  const body = [...lines, ...(trailer.length > 0 ? ["", ...trailer] : [])];
  return `${header} {\n${body.join("\n")}\n}\n`;
}
