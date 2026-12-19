import { describe, expect, it } from "bun:test";
import type { TerminalSession } from "@repo/schemas/cloud";

import { mostRecentSession, sessionLabel } from "./terminal";

function session(id: string, lastActivityAt: string): TerminalSession {
  return {
    attachedClients: 0,
    createdAt: "2025-12-01T00:00:00.000Z",
    id,
    lastActivityAt,
  };
}

const UUID_UPPER = "F3930ABD-1234-4ABC-8DEF-0123456789AB";

describe("mostRecentSession", () => {
  it("is null for no sessions", () => {
    expect(mostRecentSession([])).toBeNull();
  });

  it("is the only session when there is one", () => {
    const only = session("a", "2025-12-11T10:00:00.000Z");
    expect(mostRecentSession([only])).toBe(only);
  });

  it("is the session with the latest activity", () => {
    const a = session("a", "2025-12-11T10:00:00.000Z");
    const b = session("b", "2025-12-11T12:00:00.000Z");
    const c = session("c", "2025-12-11T11:00:00.000Z");
    expect(mostRecentSession([a, b, c])).toBe(b);
    expect(mostRecentSession([c, a, b])).toBe(b);
  });

  it("keeps the first of tied sessions", () => {
    const a = session("a", "2025-12-11T12:00:00.000Z");
    const b = session("b", "2025-12-11T12:00:00.000Z");
    expect(mostRecentSession([a, b])).toBe(a);
    expect(mostRecentSession([b, a])).toBe(b);
  });
});

describe("sessionLabel", () => {
  it("is the first block of a trailing UUID, lowercased", () => {
    expect(sessionLabel(`s_ns_${UUID_UPPER}`)).toBe("f3930abd");
  });

  it("keeps an already lowercase UUID block", () => {
    expect(sessionLabel(`s_ns_${UUID_UPPER.toLowerCase()}`)).toBe("f3930abd");
  });

  it("reads a bare UUID", () => {
    expect(sessionLabel(UUID_UPPER)).toBe("f3930abd");
  });

  it("prefers the UUID over the cloud- prefix", () => {
    expect(sessionLabel(`cloud-s_ns_${UUID_UPPER}`)).toBe("f3930abd");
  });

  it("strips a leading cloud- without a UUID", () => {
    expect(sessionLabel("cloud-main")).toBe("main");
  });

  it("leaves cloud- that does not lead", () => {
    expect(sessionLabel("my-cloud-main")).toBe("my-cloud-main");
  });

  it("leaves other ids unchanged", () => {
    expect(sessionLabel("main")).toBe("main");
    expect(sessionLabel("s_ns_not-a-uuid")).toBe("s_ns_not-a-uuid");
  });

  it("ignores a UUID that does not end the id", () => {
    const id = `${UUID_UPPER}_tail`;
    expect(sessionLabel(id)).toBe(id);
  });
});
