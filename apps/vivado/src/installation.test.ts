import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installedVersion } from "./installation";

const base = mkdtempSync(join(tmpdir(), "vivado-tools-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** A tools directory with this marker and these installed releases. */
function tools(marker: string | null, ...releases: string[]): string {
  const root = mkdtempSync(join(base, "root-"));
  if (marker !== null) writeFileSync(join(root, ".ready"), marker);
  for (const release of releases) {
    const bin = join(root, release, "Vivado/bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "vivado"), "#!/bin/sh\n", { mode: 0o755 });
  }
  return root;
}

describe("installedVersion", () => {
  test("is the marked release", () => {
    expect(installedVersion(tools("2026.2", "2026.2"))).toBe("2026.2");
    expect(installedVersion(tools("2026.2\n", "2026.2"))).toBe("2026.2");
  });

  test("follows the marker, not what else is there", () => {
    expect(installedVersion(tools("2025.1", "2025.1", "2026.2"))).toBe(
      "2025.1",
    );
  });

  test("a release that is still being installed does not count", () => {
    expect(installedVersion(tools(null, "2026.2"))).toBeNull();
    expect(installedVersion(tools("", "2026.2"))).toBeNull();
  });

  test("a marker without its release does not count", () => {
    expect(installedVersion(tools("2026.2"))).toBeNull();
    expect(installedVersion(tools("2026.2", "2025.1"))).toBeNull();
  });

  test("garbage does not count, even where a tool exists", () => {
    const root = tools("../x", "2026.2");
    const bin = join(base, "x/Vivado/bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "vivado"), "");
    expect(installedVersion(root)).toBeNull();
    expect(installedVersion(tools("latest", "latest"))).toBeNull();
    expect(installedVersion(tools(".", "2026.2"))).toBeNull();
  });

  test("a missing directory does not count", () => {
    expect(installedVersion(join(base, "none"))).toBeNull();
  });
});
