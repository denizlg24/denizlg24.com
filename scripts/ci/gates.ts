export interface GateTarget {
  id: string;
  /** Workspace packages whose dependency changes (a lockfile diff) select this target. */
  packages: string[];
  /** Globs of changed files that select this target directly. */
  paths: string[];
  /** Extra fields passed through to the workflow matrix entry. */
  matrix?: Record<string, string>;
}

const nativeShared = [
  "packages/expo-ios-targets/**",
  "packages/native-auth/**",
  "packages/native-ui/**",
];

export const gates: Record<string, GateTarget[]> = {
  "personal-ios": [
    {
      id: "stream",
      packages: ["stream-mobile"],
      paths: [
        "apps/stream-mobile/**",
        "packages/auth-sdk/**",
        "packages/expo-ios-targets/**",
        "packages/schemas/src/stream/**",
      ],
      matrix: { app: "Stream", directory: "apps/stream-mobile", extension: "" },
    },
    {
      id: "location",
      packages: ["location-mobile"],
      paths: [
        "apps/location-mobile/**",
        ...nativeShared,
        "packages/schemas/src/location.ts",
        "packages/schemas/src/mobile.ts",
      ],
      matrix: {
        app: "Location",
        directory: "apps/location-mobile",
        extension: "",
      },
    },
  ],
  "jarvis-mobile": [
    {
      id: "jarvis-mobile",
      packages: ["jarvis-mobile"],
      paths: [
        "apps/jarvis-mobile/**",
        ...nativeShared,
        "packages/utils/src/**",
        "packages/schemas/src/dashboard*.ts",
        "packages/schemas/src/work-hours.ts",
        "packages/schemas/src/jarvis.ts",
        "packages/schemas/src/mobile.ts",
      ],
    },
  ],
  // What Swift compiles or prebuild generates. The rest of Jarvis is
  // JavaScript the typecheck and tests already cover.
  "jarvis-ios": [
    {
      id: "jarvis-ios",
      packages: ["jarvis-mobile"],
      paths: [
        "apps/jarvis-mobile/app.config.ts",
        "apps/jarvis-mobile/metro.config.js",
        "apps/jarvis-mobile/package.json",
        "apps/jarvis-mobile/assets/**",
        "apps/jarvis-mobile/modules/**",
        "apps/jarvis-mobile/plugins/**",
        "apps/jarvis-mobile/targets/**",
        "apps/jarvis-mobile/scripts/ios-entitlements.ts",
        "packages/expo-ios-targets/**",
        "packages/native-ui/fonts.cjs",
      ],
    },
  ],
  "macros-mobile": [
    {
      id: "macros-mobile",
      packages: ["macros-mobile"],
      paths: [
        "apps/macros-mobile/**",
        "packages/macros-core/**",
        "packages/schemas/src/macros/**",
      ],
    },
  ],
  "sobra-mobile": [
    {
      id: "sobra-mobile",
      packages: ["sobra-mobile"],
      paths: [
        "apps/sobra-mobile/**",
        "packages/auth-sdk/**",
        "packages/expo-ios-targets/**",
        "packages/schemas/src/sobra.ts",
      ],
    },
  ],
  stream: [
    {
      id: "stream",
      packages: [
        "stream",
        "stream-mobile",
        "stream-desktop",
        "@repo/stream-player",
      ],
      paths: [
        "apps/stream/**",
        "apps/stream-mobile/**",
        "apps/stream-desktop/**",
        "packages/stream-player/**",
        "packages/schemas/**",
        "packages/auth-sdk/**",
      ],
    },
  ],
  "agent-canvas": [
    {
      id: "agent-canvas",
      packages: ["agent-canvas"],
      paths: [
        "apps/agent-canvas/**",
        "packages/ui/**",
        "scripts/update-agent-canvas-version*",
        "scripts/changelog-stub.ts",
        "scripts/ci/release-notes*",
      ],
    },
  ],
  "dr-contracts": [
    {
      id: "recovery",
      packages: [],
      paths: [
        ".github/workflows/dr-*.yml",
        "infra/dr/**",
        "infra/flatten/**",
        "infra/recovery/**",
        "infra/status/**",
        "infra/scripts/ddns-update.sh",
        "infra/scripts/posix-namespace-*",
        "infra/tailscale/policy.hujson",
        // The schema validator resolves ajv from the root, which no package owns.
        "bun.lock",
        "apps/api/scripts/posix-namespace-backup.test.ts",
      ],
    },
    {
      id: "inventory",
      packages: ["api", "deploy-agent", "@repo/cloud-core"],
      paths: [
        "apps/api/**",
        "apps/deploy-agent/**",
        "packages/cloud-core/**",
        "packages/schemas/**",
      ],
    },
  ],
};
