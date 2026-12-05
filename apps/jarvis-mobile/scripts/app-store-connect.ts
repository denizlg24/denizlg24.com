/**
 * Pure pieces of the App Store profile tooling. No I/O, so signing checks
 * can run without a developer account.
 */
import { createPrivateKey, sign, X509Certificate } from "node:crypto";

export const ASC_AUDIENCE = "appstoreconnect-v1";
/** Apple refuses tokens that live longer than 20 minutes. */
export const ASC_TOKEN_SECONDS = 15 * 60;

function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

export function createAscToken({
  keyId,
  issuerId,
  privateKey,
  now = Date.now(),
}: {
  keyId: string;
  issuerId: string;
  /** The .p8 PEM exactly as downloaded. */
  privateKey: string;
  now?: number;
}): string {
  const issuedAt = Math.floor(now / 1000);
  const header = base64url(
    JSON.stringify({ alg: "ES256", kid: keyId, typ: "JWT" }),
  );
  const payload = base64url(
    JSON.stringify({
      iss: issuerId,
      iat: issuedAt,
      exp: issuedAt + ASC_TOKEN_SECONDS,
      aud: ASC_AUDIENCE,
    }),
  );
  const signingInput = `${header}.${payload}`;
  // JWS wants the raw r||s pair, not the DER signature node emits by default.
  const signature = sign("sha256", Buffer.from(signingInput), {
    key: createPrivateKey(privateKey),
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${base64url(signature)}`;
}

export interface AscCertificate {
  id: string;
  certificateType: string;
  certificateContent: string;
}

/**
 * The profile must name the certificate whose key is in the p12 CI signs
 * with, so match on the DER fingerprint rather than trusting a type or name.
 */
export function findCertificate(
  certificates: readonly AscCertificate[],
  certificatePem: string,
): AscCertificate | undefined {
  const fingerprint = new X509Certificate(certificatePem).fingerprint256;
  return certificates.find((certificate) => {
    try {
      return (
        new X509Certificate(
          Buffer.from(certificate.certificateContent, "base64"),
        ).fingerprint256 === fingerprint
      );
    } catch {
      return false;
    }
  });
}

/** Shared by the app and both extensions; `APP_GROUP` in app.config.ts. */
export const APP_GROUP = "group.com.denizlg24.jarvis";

/**
 * Every target the App Store build signs, each with its own bundle id and
 * profile. Apple's API can enable App Groups on a bundle id but cannot assign
 * a group to it: that stays a one-time step in the developer portal (or the
 * first `bun run ios:device`, whose automatic signing does it).
 */
export const SIGNING_TARGETS = [
  {
    target: "Jarvis",
    bundleIdentifier: "com.denizlg24.jarvis",
    name: "Jarvis",
    profileName: "Jarvis App Store",
    capabilities: ["APP_GROUPS", "PUSH_NOTIFICATIONS"],
    // The API refuses to enable these; they are checkboxes in the portal.
    // MusicKit has no entitlement but its App Service must be on for the
    // catalog to answer.
    portalCapabilities: [
      "USERNOTIFICATIONS_TIMESENSITIVE",
      "WEATHER_KIT",
      "MUSIC_KIT",
    ],
    entitlements: [
      "aps-environment",
      "com.apple.security.application-groups",
      "com.apple.developer.usernotifications.time-sensitive",
      "com.apple.developer.weatherkit",
    ],
    required: [
      "aps-environment",
      "com.apple.security.application-groups",
      "com.apple.developer.weatherkit",
    ],
  },
  {
    target: "JarvisWidgetExtension",
    bundleIdentifier: "com.denizlg24.jarvis.widgets",
    name: "Jarvis Widgets",
    profileName: "Jarvis Widgets App Store",
    capabilities: ["APP_GROUPS"],
    portalCapabilities: [],
    entitlements: ["com.apple.security.application-groups"],
    required: ["com.apple.security.application-groups"],
  },
  {
    target: "JarvisShareExtension",
    bundleIdentifier: "com.denizlg24.jarvis.share",
    name: "Jarvis Share",
    profileName: "Jarvis Share App Store",
    capabilities: ["APP_GROUPS"],
    portalCapabilities: [],
    entitlements: ["com.apple.security.application-groups"],
    required: ["com.apple.security.application-groups"],
  },
] as const;

export type SigningTarget = (typeof SIGNING_TARGETS)[number];

export function signingTarget(name: string): SigningTarget {
  const target = SIGNING_TARGETS.find((candidate) => candidate.target === name);
  if (!target) {
    throw new Error(
      `Unknown target ${name}; expected ${SIGNING_TARGETS.map((candidate) => candidate.target).join(" or ")}`,
    );
  }
  return target;
}

/** Capabilities only the developer portal can turn on, still off on the bundle id. */
export function missingPortalCapabilities(
  present: readonly string[],
  target: SigningTarget,
): string[] {
  return target.portalCapabilities.filter(
    (capability) => !present.includes(capability),
  );
}

export function missingCapabilities(
  present: readonly string[],
  target: SigningTarget = SIGNING_TARGETS[0],
): string[] {
  return target.capabilities.filter(
    (capability) => !present.includes(capability),
  );
}

/**
 * What codesign adds to every signed target; `beta-reports-active` comes from
 * the App Store profile and is what lets TestFlight take the build.
 */
const SIGNING_ENTITLEMENTS = [
  "application-identifier",
  "beta-reports-active",
  "com.apple.developer.team-identifier",
  "get-task-allow",
  "keychain-access-groups",
];

/**
 * `signed: false` checks the entitlements file prebuild generates, before
 * codesign adds `get-task-allow`, so an unsigned CI build can run it too.
 */
export function entitlementProblems(
  entitlements: Record<string, unknown>,
  {
    signed = true,
    target = SIGNING_TARGETS[0],
  }: { signed?: boolean; target?: SigningTarget } = {},
): string[] {
  const allowed = new Set<string>([
    ...SIGNING_ENTITLEMENTS,
    ...target.entitlements,
  ]);
  const problems = Object.keys(entitlements)
    .filter((key) => !allowed.has(key))
    .map((key) => `unexpected entitlement ${key}`);
  if (signed && entitlements["get-task-allow"] !== false) {
    problems.push("get-task-allow must be false in a distribution build");
  }
  if (
    signed &&
    target.target === "Jarvis" &&
    "aps-environment" in entitlements &&
    entitlements["aps-environment"] !== "production"
  ) {
    problems.push("aps-environment must be production in an App Store build");
  }
  for (const key of target.required) {
    if (!(key in entitlements)) problems.push(`missing ${key}`);
  }
  const groups = entitlements["com.apple.security.application-groups"];
  if (
    groups !== undefined &&
    !(Array.isArray(groups) && groups.length === 1 && groups[0] === APP_GROUP)
  ) {
    problems.push(`the only App Group must be ${APP_GROUP}`);
  }
  return problems;
}
