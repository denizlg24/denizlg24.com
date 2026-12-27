import { afterEach, describe, expect, test } from "bun:test";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
} from "y-protocols/awareness";
import * as Y from "yjs";
import { stampAwareness } from "@/server/sync/awareness";

const PERSON = { id: "person-1", name: "Deniz" };
const open: Awareness[] = [];

function awareness(clientID: number) {
  const doc = new Y.Doc();
  doc.clientID = clientID;
  const made = new Awareness(doc);
  open.push(made);
  return made;
}

function receiver(update: Uint8Array | null) {
  const other = awareness(999);
  if (update) applyAwarenessUpdate(other, update, null);
  return other;
}

const encode = (from: Awareness, clients = [from.clientID]) =>
  encodeAwarenessUpdate(from, clients);

afterEach(() => {
  for (const made of open.splice(0)) made.destroy();
});

describe("stampAwareness", () => {
  test("the sender's state arrives with the real person on it", () => {
    const sender = awareness(1);
    sender.setLocalState({
      user: { id: "boss", name: "The Boss", admin: true },
      cursor: { anchor: 3, head: 5 },
    });
    const stamped = stampAwareness(encode(sender), PERSON, (c) => c === 1);
    expect(receiver(stamped).states.get(1)).toEqual({
      user: PERSON,
      cursor: { anchor: 3, head: 5 },
    });
  });

  test("a state that claims nobody is stamped too", () => {
    const sender = awareness(1);
    sender.setLocalState({ file: "abc" });
    const stamped = stampAwareness(encode(sender), PERSON, () => true);
    expect(receiver(stamped).states.get(1)).toEqual({
      user: PERSON,
      file: "abc",
    });
  });

  test("states of clients the sender does not own are dropped", () => {
    const sender = awareness(1);
    const victim = awareness(2);
    sender.setLocalState({ file: "mine" });
    victim.setLocalState({ file: "forged" });
    applyAwarenessUpdate(sender, encode(victim), null);
    const stamped = stampAwareness(
      encode(sender, [2, 1]),
      PERSON,
      (client) => client === 1,
    );
    const { states } = receiver(stamped);
    expect(states.get(1)).toEqual({ user: PERSON, file: "mine" });
    expect(states.has(2)).toBe(false);
  });

  test("every state the sender owns is stamped", () => {
    const sender = awareness(1);
    const second = awareness(2);
    sender.setLocalState({ file: "a" });
    second.setLocalState({ file: "b" });
    applyAwarenessUpdate(sender, encode(second), null);
    const { states } = receiver(
      stampAwareness(encode(sender, [1, 2]), PERSON, () => true),
    );
    expect(states.get(1)).toEqual({ user: PERSON, file: "a" });
    expect(states.get(2)).toEqual({ user: PERSON, file: "b" });
  });

  test("nothing is left when the sender owns none of it", () => {
    const sender = awareness(1);
    sender.setLocalState({ file: "a" });
    expect(stampAwareness(encode(sender), PERSON, () => false)).toBeNull();
  });

  test("nothing is left of an update without entries", () => {
    const sender = awareness(1);
    expect(stampAwareness(encode(sender, []), PERSON, () => true)).toBeNull();
  });

  test("later updates follow earlier ones, and leaving clears the state", () => {
    const sender = awareness(1);
    const other = receiver(null);
    const relay = () => {
      const stamped = stampAwareness(encode(sender), PERSON, () => true);
      if (!stamped) throw new Error("nothing to relay");
      applyAwarenessUpdate(other, stamped, null);
    };
    sender.setLocalState({ cursor: 1 });
    relay();
    expect(other.states.get(1)).toEqual({ user: PERSON, cursor: 1 });
    sender.setLocalState({ cursor: 2 });
    relay();
    expect(other.states.get(1)).toEqual({ user: PERSON, cursor: 2 });
    sender.setLocalState(null);
    relay();
    expect(other.states.has(1)).toBe(false);
  });

  test("a client cannot make someone else leave", () => {
    const victim = awareness(2);
    victim.setLocalState(null);
    expect(
      stampAwareness(encode(victim), PERSON, (client) => client === 1),
    ).toBeNull();
  });

  test("an oversized state is dropped", () => {
    const sender = awareness(1);
    sender.setLocalState({ junk: "x".repeat(20_000) });
    expect(stampAwareness(encode(sender), PERSON, () => true)).toBeNull();
  });

  test("an oversized state does not take a normal one with it", () => {
    const sender = awareness(1);
    const second = awareness(2);
    sender.setLocalState({ junk: "x".repeat(20_000) });
    second.setLocalState({ note: "y".repeat(1_000) });
    applyAwarenessUpdate(sender, encode(second), null);
    const { states } = receiver(
      stampAwareness(encode(sender, [1, 2]), PERSON, () => true),
    );
    expect(states.has(1)).toBe(false);
    expect(states.get(2)).toEqual({ user: PERSON, note: "y".repeat(1_000) });
  });
});
