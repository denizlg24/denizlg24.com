import { describe, expect, test } from "bun:test";
import { contactTopicSchema } from "@repo/schemas";
import { TOPICS, topicFrom } from "./topics";

describe("TOPICS", () => {
  test("offers every topic the contact API takes exactly once", () => {
    expect(TOPICS.map(({ value }) => value).toSorted()).toEqual(
      contactTopicSchema.options.toSorted(),
    );
  });

  test("labels every topic", () => {
    expect(TOPICS.filter(({ label }) => label.trim() === "")).toEqual([]);
  });
});

describe("topicFrom", () => {
  test.each(contactTopicSchema.options)("recognises %s", (topic) => {
    expect(topicFrom(topic)).toBe(topic);
  });

  test.each([
    "gossip",
    "Investing",
    " investing",
    "early access",
    "constructor",
    "",
  ])("does not recognise %p", (value) => {
    expect(topicFrom(value)).toBeUndefined();
  });

  test("has no topic without a value", () => {
    expect(topicFrom(undefined)).toBeUndefined();
  });

  test.each<[string, string[]]>([
    ["no values", []],
    ["one known topic", ["investing"]],
    ["several known topics", ["investing", "press"]],
  ])("has no topic for a list of %s", (_case, value) => {
    expect(topicFrom(value)).toBeUndefined();
  });
});
