import { expect, test } from "bun:test";
import { issueText, lastUserText } from "./messages";

test("turns with text can be saved, none or only empty ones cannot", () => {
  expect(issueText([{ role: "user", content: "Hi" }])).toBeNull();
  expect(issueText([])).toBeTruthy();
  expect(issueText([{ role: "user", content: "" }])).toBeTruthy();
});

test("an empty turn can be saved beside one with text", () => {
  expect(
    issueText([
      { role: "system", content: "" },
      { role: "user", content: "Hi" },
      { role: "assistant", content: "" },
    ]),
  ).toBeNull();
});

test("turns that are all empty cannot be saved", () => {
  expect(
    issueText([
      { role: "system", content: "" },
      { role: "user", content: "" },
    ]),
  ).toBeTruthy();
});

test("more turns than the contract's 200 cannot be saved", () => {
  const turns = (length: number) =>
    Array.from({ length }, () => ({ role: "user" as const, content: "Hi" }));
  expect(issueText(turns(200))).toBeNull();
  expect(issueText(turns(201))).toBeTruthy();
});

test("the last user text is the newest user turn's", () => {
  expect(
    lastUserText([
      { role: "user", content: "one" },
      { role: "user", content: "two" },
      { role: "assistant", content: "three" },
    ]),
  ).toBe("two");
  expect(lastUserText([])).toBe("");
});
