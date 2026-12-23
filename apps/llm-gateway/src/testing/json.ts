import type { JsonValue } from "@repo/llm-core/schema";

export type { JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export function parseJson(text: string): JsonValue {
  const value: JsonValue = JSON.parse(text);
  return value;
}

export function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function pick(
  value: JsonValue | undefined,
  ...path: (string | number)[]
): JsonValue | undefined {
  let current = value;
  for (const step of path) {
    if (typeof step === "number") {
      if (!Array.isArray(current)) return undefined;
      current = current[step];
    } else {
      if (!isObject(current)) return undefined;
      current = current[step];
    }
  }
  return current;
}
