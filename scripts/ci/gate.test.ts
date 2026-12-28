import { describe, expect, it } from "bun:test";
import { selectTargets } from "./gate";
import { gates } from "./gates";

const ids = (gate: string, changed: string[], affected: string[] | null) =>
  selectTargets(
    gate,
    gates[gate] ?? [],
    changed,
    affected === null ? null : new Set(affected),
  ).targets.map((target) => target.id);

const targetIds = (gate: string) =>
  (gates[gate] ?? []).map((target) => target.id).sort();

describe("selectTargets", () => {
  it("ignores documentation anywhere in an app", () => {
    expect(
      ids("personal-ios", ["apps/location-mobile/AGENTS.md", "CLAUDE.md"], []),
    ).toEqual([]);
  });

  it("selects only the app whose directory changed", () => {
    expect(
      ids("personal-ios", ["apps/location-mobile/src/app/index.tsx"], []),
    ).toEqual(["location"]);
  });

  it("selects the apps that share a changed package", () => {
    expect(
      ids("personal-ios", ["packages/expo-ios-targets/index.js"], []).sort(),
    ).toEqual(["location", "stream"]);
  });

  it("does not rebuild for an unrelated lockfile change", () => {
    expect(ids("personal-ios", ["bun.lock"], ["stockwatcher"])).toEqual([]);
    expect(ids("macros-mobile", ["bun.lock"], ["stockwatcher"])).toEqual([]);
  });

  it("rebuilds only the apps turbo reports for a lockfile change", () => {
    expect(
      ids("personal-ios", ["bun.lock"], ["stockwatcher", "location-mobile"]),
    ).toEqual(["location"]);
  });

  it("falls back to everything when the lockfile cannot be analysed", () => {
    expect(ids("personal-ios", ["bun.lock"], null).sort()).toEqual([
      "location",
      "stream",
    ]);
  });

  it("treats a root manifest or its own workflow as touching everything", () => {
    expect(ids("macros-mobile", ["package.json"], [])).toEqual([
      "macros-mobile",
    ]);
    expect(ids("stream", [".github/workflows/stream.yml"], [])).toEqual([
      "stream",
    ]);
  });

  it("selects nothing for a stockwatcher-only source change", () => {
    for (const gate of Object.keys(gates)) {
      expect(
        ids(gate, ["apps/stockwatcher/lib/routines.ts"], ["stockwatcher"]),
      ).toEqual([]);
    }
  });

  it("selects only DR recovery when a stockwatcher change touches the lockfile", () => {
    const changed = ["apps/stockwatcher/lib/routines.ts", "bun.lock"];
    const selected = Object.keys(gates).flatMap((gate) =>
      ids(gate, changed, ["stockwatcher"]).map((id) => `${gate}/${id}`),
    );
    expect(selected).toEqual(["dr-contracts/recovery"]);
  });
});

describe("personal-ios gate", () => {
  it("builds only stream and location", () => {
    expect(targetIds("personal-ios")).toEqual(["location", "stream"]);
  });

  it.each([
    "apps/hours-mobile/src/app/index.tsx",
    "apps/hours-mobile/package.json",
    "apps/voice-mobile/src/app/index.tsx",
    "apps/voice-mobile/package.json",
    "packages/tts/src/index.ts",
  ])("selects nothing for a change to %s", (path) => {
    expect(ids("personal-ios", [path], [])).toEqual([]);
  });

  it("selects nothing for a lockfile change reaching only the retired apps", () => {
    expect(
      ids("personal-ios", ["bun.lock"], ["hours-mobile", "voice-mobile"]),
    ).toEqual([]);
  });

  it.each([
    "packages/native-ui/src/button.tsx",
    "packages/native-auth/src/index.ts",
  ])("selects only location for a change to %s", (path) => {
    expect(ids("personal-ios", [path], [])).toEqual(["location"]);
  });
});

describe("jarvis-mobile gate", () => {
  it("has one target, jarvis-mobile", () => {
    expect((gates["jarvis-mobile"] ?? []).map((target) => target.id)).toEqual([
      "jarvis-mobile",
    ]);
  });

  it("selects jarvis for a change inside the app", () => {
    expect(
      ids(
        "jarvis-mobile",
        ["apps/jarvis-mobile/src/features/jarvis/transcript.ts"],
        [],
      ),
    ).toEqual(["jarvis-mobile"]);
  });

  it.each([
    "packages/native-ui/src/button.tsx",
    "packages/native-auth/src/index.ts",
    "packages/expo-ios-targets/src/widgets.ts",
    "packages/utils/src/changelog.ts",
    "packages/schemas/src/jarvis.ts",
    "packages/schemas/src/mobile.ts",
    "packages/schemas/src/work-hours.ts",
    "packages/schemas/src/dashboard.ts",
    "packages/schemas/src/dashboard-notifications.ts",
  ])("selects jarvis for a change to %s", (path) => {
    expect(ids("jarvis-mobile", [path], [])).toEqual(["jarvis-mobile"]);
  });

  it("ignores schemas jarvis does not use", () => {
    expect(
      ids("jarvis-mobile", ["packages/schemas/src/finance.ts"], []),
    ).toEqual([]);
  });

  it("ignores documentation in the app", () => {
    expect(ids("jarvis-mobile", ["apps/jarvis-mobile/AGENTS.md"], [])).toEqual(
      [],
    );
  });

  it("rebuilds for a lockfile change only when turbo reports jarvis-mobile", () => {
    expect(
      ids("jarvis-mobile", ["bun.lock"], ["stockwatcher", "jarvis-mobile"]),
    ).toEqual(["jarvis-mobile"]);
    expect(ids("jarvis-mobile", ["bun.lock"], ["stockwatcher"])).toEqual([]);
  });

  it("is gone from the personal-ios gate", () => {
    const personal = (gates["personal-ios"] ?? []).map((target) => target.id);
    expect(personal).not.toContain("dashboard");
  });
});

describe("jarvis-ios gate", () => {
  it("has one target, jarvis-ios", () => {
    expect(targetIds("jarvis-ios")).toEqual(["jarvis-ios"]);
  });

  it.each([
    "apps/jarvis-mobile/app.config.ts",
    "apps/jarvis-mobile/package.json",
    "apps/jarvis-mobile/metro.config.js",
    "apps/jarvis-mobile/modules/jarvis-native/index.ts",
    "apps/jarvis-mobile/modules/jarvis-native/ios/JarvisNativeModule.swift",
    "apps/jarvis-mobile/plugins/with-jarvis-targets.js",
    "apps/jarvis-mobile/targets/widgets/JarvisWidgets.swift",
    "apps/jarvis-mobile/assets/icon.png",
    "apps/jarvis-mobile/scripts/ios-entitlements.ts",
    "packages/expo-ios-targets/index.js",
    "packages/expo-ios-targets/package.json",
    "packages/native-ui/fonts.cjs",
    ".github/workflows/jarvis-ios.yml",
  ])("compiles the native app for a change to %s", (path) => {
    expect(ids("jarvis-ios", [path], [])).toEqual(["jarvis-ios"]);
  });

  it.each([
    "apps/jarvis-mobile/src/features/jarvis/transcript.ts",
    "apps/jarvis-mobile/src/app/index.tsx",
    "packages/utils/src/changelog.ts",
    "packages/schemas/src/jarvis.ts",
    "packages/native-ui/src/button.tsx",
    "packages/native-ui/src/fonts.ts",
    "packages/native-ui/package.json",
    "packages/native-auth/src/index.ts",
    "apps/jarvis-mobile/AGENTS.md",
    "apps/jarvis-mobile/modules/jarvis-native/README.md",
  ])("does not compile the native app for a change to %s", (path) => {
    expect(ids("jarvis-ios", [path], [])).toEqual([]);
  });

  it("compiles for a lockfile change only when it reaches jarvis-mobile", () => {
    expect(
      ids("jarvis-ios", ["bun.lock"], ["stockwatcher", "jarvis-mobile"]),
    ).toEqual(["jarvis-ios"]);
    expect(ids("jarvis-ios", ["bun.lock"], ["location-mobile"])).toEqual([]);
  });

  it("compiles when the lockfile cannot be analysed", () => {
    expect(ids("jarvis-ios", ["bun.lock"], null)).toEqual(["jarvis-ios"]);
  });

  it("compiles when one native file sits among JavaScript changes", () => {
    expect(
      ids(
        "jarvis-ios",
        [
          "apps/jarvis-mobile/src/features/jarvis/transcript.ts",
          "packages/schemas/src/jarvis.ts",
          "apps/jarvis-mobile/targets/widgets/JarvisWidgets.swift",
        ],
        [],
      ),
    ).toEqual(["jarvis-ios"]);
  });
});

describe("sobra-mobile gate", () => {
  it("has one target, sobra-mobile", () => {
    expect(targetIds("sobra-mobile")).toEqual(["sobra-mobile"]);
  });

  it.each([
    "apps/sobra-mobile/src/app/index.tsx",
    "apps/sobra-mobile/app.config.ts",
    "apps/sobra-mobile/package.json",
    "apps/sobra-mobile/assets/icon.png",
    "packages/auth-sdk/src/index.ts",
    "packages/auth-sdk/package.json",
    "packages/expo-ios-targets/index.js",
    "packages/schemas/src/sobra.ts",
  ])("selects sobra-mobile for a change to %s", (path) => {
    expect(ids("sobra-mobile", [path], [])).toEqual(["sobra-mobile"]);
  });

  it.each([
    "packages/schemas/src/finance.ts",
    "packages/schemas/src/index.ts",
    "apps/sobra/app/page.tsx",
    "apps/sobra/package.json",
    "apps/jarvis-mobile/src/app/index.tsx",
    "apps/sobra-mobile/AGENTS.md",
    "apps/sobra-mobile/CHANGELOG.md",
    "packages/auth-sdk/README.md",
  ])("selects nothing for a change to %s", (path) => {
    expect(ids("sobra-mobile", [path], [])).toEqual([]);
  });

  it("rebuilds for a lockfile change only when turbo reports sobra-mobile", () => {
    expect(
      ids("sobra-mobile", ["bun.lock"], ["stockwatcher", "sobra-mobile"]),
    ).toEqual(["sobra-mobile"]);
    expect(ids("sobra-mobile", ["bun.lock"], ["stockwatcher"])).toEqual([]);
    expect(ids("sobra-mobile", ["bun.lock"], ["sobra"])).toEqual([]);
    expect(ids("sobra-mobile", ["bun.lock"], [])).toEqual([]);
  });

  it("selects sobra-mobile when its code changes among the website's", () => {
    expect(
      ids(
        "sobra-mobile",
        ["apps/sobra/app/page.tsx", "packages/schemas/src/sobra.ts"],
        ["sobra"],
      ),
    ).toEqual(["sobra-mobile"]);
  });
});

describe("dr-contracts gate", () => {
  it("has exactly the recovery and inventory targets", () => {
    expect(targetIds("dr-contracts")).toEqual(["inventory", "recovery"]);
  });

  it.each([
    "infra/dr/recover",
    "infra/dr/lib/common.sh",
    "infra/recovery/preflight",
    "infra/status/agent.py",
    "infra/flatten/merge3",
    "infra/scripts/ddns-update.sh",
    "infra/scripts/posix-namespace-backup.sh",
    "infra/scripts/posix-namespace-restore-verify.sh",
    "infra/tailscale/policy.hujson",
    ".github/workflows/dr-weekly-alert-test.yml",
  ])("runs the full suite for a change to %s", (path) => {
    expect(ids("dr-contracts", [path], [])).toContain("recovery");
  });

  it.each([
    "apps/api/src/index.ts",
    "apps/deploy-agent/src/caddy.ts",
    "packages/cloud-core/src/db/schema.ts",
    "packages/schemas/src/jarvis.ts",
  ])("runs only the inventory for a change to %s", (path) => {
    expect(ids("dr-contracts", [path], [])).toEqual(["inventory"]);
  });

  it.each([
    "apps/api/scripts/posix-namespace-backup.test.ts",
    "package.json",
    ".github/workflows/dr-contracts.yml",
  ])("runs both targets for a change to %s", (path) => {
    expect(ids("dr-contracts", [path], []).sort()).toEqual([
      "inventory",
      "recovery",
    ]);
  });

  it.each(["api", "deploy-agent", "@repo/cloud-core"])(
    "runs both targets for a lockfile change reaching %s",
    (name) => {
      expect(ids("dr-contracts", ["bun.lock"], [name]).sort()).toEqual([
        "inventory",
        "recovery",
      ]);
    },
  );

  it("runs only recovery for a lockfile change reaching only an unrelated app", () => {
    expect(ids("dr-contracts", ["bun.lock"], ["location-mobile"])).toEqual([
      "recovery",
    ]);
  });

  it("runs only recovery for a lockfile change reaching no package", () => {
    expect(ids("dr-contracts", ["bun.lock"], [])).toEqual(["recovery"]);
  });

  it("runs both targets when the lockfile cannot be analysed", () => {
    expect(ids("dr-contracts", ["bun.lock"], null).sort()).toEqual([
      "inventory",
      "recovery",
    ]);
  });

  it("runs both targets when API and recovery files change together", () => {
    expect(
      ids(
        "dr-contracts",
        ["apps/api/src/index.ts", "infra/dr/recover"],
        [],
      ).sort(),
    ).toEqual(["inventory", "recovery"]);
  });
});
