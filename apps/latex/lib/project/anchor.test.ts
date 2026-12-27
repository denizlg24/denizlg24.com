import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import {
  anchorSpan,
  applyProposal,
  placeProposal,
  rejectProposal,
} from "@/lib/project/anchor";
import {
  addText,
  listFiles,
  type Proposal,
  proposals,
  trashFile,
} from "@/lib/project/doc";

const BODY = "The quick brown fox jumps.";
const BEFORE = "brown";
const AT = BODY.indexOf(BEFORE);

function sync(a: Y.Doc, b: Y.Doc) {
  const fromA = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
  const fromB = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
  Y.applyUpdate(b, fromA);
  Y.applyUpdate(a, fromB);
}

function textOf(doc: Y.Doc): Y.Text {
  const file = listFiles(doc)[0];
  if (file?.kind !== "text") throw new Error("no text file");
  return file.text;
}

function propose(
  doc: Y.Doc,
  file: string,
  from: number,
  to: number,
  after: string,
  id = "p",
): Proposal {
  const text = textOf(doc);
  const proposal: Proposal = {
    file,
    ...anchorSpan(text, { from, to }),
    before: text.toString().slice(from, to),
    after,
    why: "clearer",
    by: "assistant",
    at: 1_700_000_000_000,
    state: "open",
  };
  proposals(doc).set(id, proposal);
  return proposal;
}

function setup(body = BODY, from = AT, to = AT + BEFORE.length, after = "red") {
  const doc = new Y.Doc();
  const file = addText(doc, "main.tex", body);
  const proposal = propose(doc, file, from, to, after);
  return { doc, file, text: textOf(doc), proposal };
}

function placed(doc: Y.Doc, proposal: Proposal) {
  const placement = placeProposal(doc, proposal);
  if (placement.kind === "gone") return { kind: placement.kind, passage: null };
  const { from, to } = placement.span;
  return {
    kind: placement.kind,
    passage: placement.text.toString().slice(from, to),
    from,
    to,
  };
}

describe("where a proposal sits", () => {
  test("on an untouched text it is exactly the span it was made for", () => {
    const { doc, proposal } = setup();
    expect(placed(doc, proposal)).toEqual({
      kind: "ready",
      passage: "brown",
      from: AT,
      to: AT + 5,
    });
  });

  test.each([
    ["the whole text", 0, BODY.length],
    ["the start", 0, 3],
    ["the end", BODY.length - 6, BODY.length],
  ])("a passage covering %s is placed", (_, from, to) => {
    const { doc, proposal } = setup(BODY, from, to);
    expect(placed(doc, proposal)).toMatchObject({ kind: "ready", from, to });
  });

  test("it moves along with text inserted before", () => {
    const { doc, text, proposal } = setup();
    text.insert(0, "Look: ");
    expect(placed(doc, proposal)).toEqual({
      kind: "ready",
      passage: "brown",
      from: AT + 6,
      to: AT + 11,
    });
  });

  test("it moves back when text before is removed", () => {
    const { doc, text, proposal } = setup();
    text.delete(0, 4);
    expect(placed(doc, proposal)).toMatchObject({
      kind: "ready",
      from: AT - 4,
      to: AT + 1,
    });
  });

  test("it stays when text after it is inserted and removed", () => {
    const { doc, text, proposal } = setup();
    text.insert(text.length, " Really.");
    text.delete(AT + 6, 4);
    expect(placed(doc, proposal)).toMatchObject({
      kind: "ready",
      from: AT,
      to: AT + 5,
    });
  });

  test("text typed right after the passage is not part of it", () => {
    const { doc, text, proposal } = setup();
    text.insert(AT + 5, "ish");
    expect(placed(doc, proposal)).toEqual({
      kind: "ready",
      passage: "brown",
      from: AT,
      to: AT + 5,
    });
  });

  test("text typed right after a passage at the very end is not part of it", () => {
    const { doc, text, proposal } = setup("end", 0, 3);
    text.insert(3, "ing");
    expect(placed(doc, proposal)).toMatchObject({
      kind: "ready",
      from: 0,
      to: 3,
    });
  });

  test("text typed right before the passage is not part of it", () => {
    const { doc, text, proposal } = setup();
    text.insert(AT, "dark ");
    expect(placed(doc, proposal)).toMatchObject({
      kind: "ready",
      from: AT + 5,
      to: AT + 10,
    });
  });

  test("it stays with its neighbours removed on both sides", () => {
    const { doc, text, proposal } = setup();
    text.delete(AT + 5, text.length - AT - 5);
    text.delete(0, AT);
    expect(text.toString()).toBe("brown");
    expect(placed(doc, proposal)).toMatchObject({
      kind: "ready",
      from: 0,
      to: 5,
    });
  });

  test("it stays attached through edits another replica made while away", () => {
    const { doc, text, proposal } = setup();
    const other = new Y.Doc();
    sync(doc, other);
    textOf(other).insert(0, "Hey! ");
    textOf(other).delete(textOf(other).length - 1, 1);
    text.insert(AT, "very ");
    sync(doc, other);
    for (const replica of [doc, other])
      expect(placed(replica, proposal)).toMatchObject({
        kind: "ready",
        passage: "brown",
        from: AT + 10,
      });
  });

  test("the second of two identical words is the one that stays marked", () => {
    const { doc, text, proposal } = setup("red red red", 4, 7, "blue");
    text.delete(0, 4);
    expect(placed(doc, proposal)).toMatchObject({
      kind: "ready",
      from: 0,
      to: 3,
    });
    applyProposal(doc, "p", "deniz", null);
    expect(text.toString()).toBe("blue red");
  });
});

describe("a passage that is no longer there", () => {
  test.each([
    ["a letter typed inside", (text: Y.Text) => text.insert(AT + 2, "X")],
    ["a letter removed", (text: Y.Text) => text.delete(AT + 2, 1)],
    ["the passage deleted", (text: Y.Text) => text.delete(AT, 5)],
  ])("%s moves the text on, and applying changes nothing", (_, edit) => {
    const { doc, text, proposal } = setup();
    edit(text);
    const now = text.toString();
    expect(placeProposal(doc, proposal).kind).toBe("moved-on");
    expect(applyProposal(doc, "p", "deniz", null)).toBe("moved-on");
    expect(text.toString()).toBe(now);
    expect(proposals(doc).get("p")).toEqual(proposal);
  });

  test("a trashed file is gone", () => {
    const { doc, file, text, proposal } = setup();
    trashFile(doc, file);
    expect(placeProposal(doc, proposal)).toEqual({ kind: "gone" });
    expect(applyProposal(doc, "p", "deniz", null)).toBe("gone");
    expect(text.toString()).toBe(BODY);
  });

  test("a file that never existed is gone", () => {
    const { doc, proposal } = setup();
    expect(placeProposal(doc, { ...proposal, file: "nobody" })).toEqual({
      kind: "gone",
    });
  });

  test.each([
    "",
    "garbage",
    "{}",
    "[]",
    "null",
    "42",
    '"text"',
    "{",
    "AAAA",
    "////",
    "%%%",
    '{"type":null,"tname":null,"item":null,"assoc":0}',
    '{"item":{"client":-1,"clock":"x"}}',
  ])("the garbage anchor %j is gone, not an exception", (anchor) => {
    const { doc, text, proposal } = setup();
    for (const bad of [
      { ...proposal, from: anchor },
      { ...proposal, to: anchor },
      { ...proposal, from: anchor, to: anchor },
    ]) {
      expect(placeProposal(doc, bad)).toEqual({ kind: "gone" });
      proposals(doc).set("bad", bad);
      expect(applyProposal(doc, "bad", "deniz", null)).toBe("gone");
    }
    expect(text.toString()).toBe(BODY);
  });
});

describe("deciding", () => {
  test("applying replaces exactly the passage and records who accepted", () => {
    const { doc, text, proposal } = setup();
    expect(applyProposal(doc, "p", "deniz", null)).toBe("ready");
    expect(text.toString()).toBe("The quick red fox jumps.");
    expect(proposals(doc).get("p")).toEqual({
      ...proposal,
      state: "accepted",
      decidedBy: "deniz",
    });
  });

  test("applying again changes nothing", () => {
    const { doc, text } = setup();
    applyProposal(doc, "p", "deniz", null);
    expect(applyProposal(doc, "p", "ana", null)).toBe("decided");
    expect(text.toString()).toBe("The quick red fox jumps.");
    expect(proposals(doc).get("p")?.decidedBy).toBe("deniz");
  });

  test("applying again changes nothing when the new text contains the old", () => {
    const { doc, text } = setup(BODY, AT, AT + 5, "brown and brown");
    applyProposal(doc, "p", "deniz", null);
    expect(applyProposal(doc, "p", "deniz", null)).toBe("decided");
    expect(text.toString()).toBe("The quick brown and brown fox jumps.");
  });

  test("text typed around the passage is kept", () => {
    const { doc, text } = setup();
    text.insert(AT + 5, "ish");
    text.insert(AT, "dark ");
    expect(applyProposal(doc, "p", "deniz", null)).toBe("ready");
    expect(text.toString()).toBe("The quick dark redish fox jumps.");
  });

  test("an empty replacement deletes the passage", () => {
    const { doc, text } = setup(BODY, AT, AT + 6, "");
    expect(applyProposal(doc, "p", "deniz", null)).toBe("ready");
    expect(text.toString()).toBe("The quick fox jumps.");
  });

  test.each([
    ["start", 0, "red The quick brown fox jumps."],
    ["middle", AT, "The quick red brown fox jumps."],
    ["end", BODY.length, "The quick brown fox jumps.red "],
  ])("an empty passage inserts at the %s", (_, at, wanted) => {
    const { doc, text } = setup(BODY, at, at, "red ");
    expect(applyProposal(doc, "p", "deniz", null)).toBe("ready");
    expect(text.toString()).toBe(wanted);
  });

  test("an insertion into an empty file works", () => {
    const { doc, text } = setup("", 0, 0, "hello");
    expect(applyProposal(doc, "p", "deniz", null)).toBe("ready");
    expect(text.toString()).toBe("hello");
  });

  test("an insertion follows text typed before it", () => {
    const { doc, text } = setup(BODY, AT, AT, "red ");
    text.insert(0, "Hm. ");
    expect(applyProposal(doc, "p", "deniz", null)).toBe("ready");
    expect(text.toString()).toBe("Hm. The quick red brown fox jumps.");
  });

  test("an insertion still works after someone typed at that very point", () => {
    const { doc, text, proposal } = setup("ab", 1, 1, "NEW");
    text.insert(1, "typed");
    const placement = placeProposal(doc, proposal);
    expect(placement.kind).toBe("ready");
    if (placement.kind === "ready")
      expect(placement.span.from).toBe(placement.span.to);
    expect(applyProposal(doc, "p", "deniz", null)).toBe("ready");
    expect(["aNEWtypedb", "atypedNEWb"]).toContain(text.toString());
  });

  test("rejecting changes no text and closes the proposal", () => {
    const { doc, text, proposal } = setup();
    rejectProposal(doc, "p", "ana");
    expect(text.toString()).toBe(BODY);
    expect(proposals(doc).get("p")).toEqual({
      ...proposal,
      state: "rejected",
      decidedBy: "ana",
    });
    expect(applyProposal(doc, "p", "deniz", null)).toBe("decided");
    expect(text.toString()).toBe(BODY);
  });

  test("two proposals in one file are applied independently", () => {
    const { doc, file, text } = setup();
    const at = BODY.indexOf("quick");
    propose(doc, file, at, at + 5, "extraordinarily slow", "q");
    expect(applyProposal(doc, "q", "deniz", null)).toBe("ready");
    expect(applyProposal(doc, "p", "deniz", null)).toBe("ready");
    expect(text.toString()).toBe("The extraordinarily slow red fox jumps.");
  });
});
