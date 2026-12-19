import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  APP_GROUP,
  type AscCertificate,
  createAscToken,
  entitlementProblems,
  findCertificate,
  missingCapabilities,
  missingPortalCapabilities,
  SIGNING_TARGETS,
  signingTarget,
} from "./app-store-connect";

const GROUPS = "com.apple.security.application-groups";
const WEATHERKIT = "com.apple.developer.weatherkit";

const app = signingTarget("Jarvis");
const widgets = signingTarget("JarvisWidgetExtension");
const share = signingTarget("JarvisShareExtension");
const extensions = [widgets, share];

const sorted = (values: readonly string[]) => [...values].sort();

const signingKeys = (bundleIdentifier: string): Record<string, unknown> => ({
  "application-identifier": `ABCDE12345.${bundleIdentifier}`,
  "beta-reports-active": true,
  "com.apple.developer.team-identifier": "ABCDE12345",
  "get-task-allow": false,
  "keychain-access-groups": ["ABCDE12345.*"],
});

const signedApp = (): Record<string, unknown> => ({
  ...signingKeys("com.denizlg24.jarvis"),
  "aps-environment": "production",
  [GROUPS]: [APP_GROUP],
  "com.apple.developer.usernotifications.time-sensitive": true,
  [WEATHERKIT]: true,
});

const signedExtension = (
  bundleIdentifier: string,
): Record<string, unknown> => ({
  ...signingKeys(bundleIdentifier),
  [GROUPS]: [APP_GROUP],
});

const without = (record: Record<string, unknown>, key: string) => {
  const copy = { ...record };
  delete copy[key];
  return copy;
};

describe("signing targets", () => {
  test("are the app and its two extensions with their bundle ids", () => {
    expect(
      SIGNING_TARGETS.map((target) => [target.target, target.bundleIdentifier]),
    ).toEqual([
      ["Jarvis", "com.denizlg24.jarvis"],
      ["JarvisWidgetExtension", "com.denizlg24.jarvis.widgets"],
      ["JarvisShareExtension", "com.denizlg24.jarvis.share"],
    ]);
  });

  test("share one app group", () => {
    expect(APP_GROUP).toBe("group.com.denizlg24.jarvis");
  });

  test("are looked up by Xcode target name", () => {
    expect(app.bundleIdentifier).toBe("com.denizlg24.jarvis");
    expect(widgets.bundleIdentifier).toBe("com.denizlg24.jarvis.widgets");
    expect(share.bundleIdentifier).toBe("com.denizlg24.jarvis.share");
  });

  test("an unknown target name throws", () => {
    expect(() => signingTarget("Dashboard")).toThrow();
    expect(() => signingTarget("")).toThrow();
  });
});

describe("missingCapabilities", () => {
  test("the app needs app groups and push notifications", () => {
    expect(sorted(missingCapabilities([], app))).toEqual([
      "APP_GROUPS",
      "PUSH_NOTIFICATIONS",
    ]);
  });

  test("defaults to the app target", () => {
    expect(sorted(missingCapabilities([]))).toEqual([
      "APP_GROUPS",
      "PUSH_NOTIFICATIONS",
    ]);
    expect(missingCapabilities(["APP_GROUPS"])).toEqual(["PUSH_NOTIFICATIONS"]);
  });

  test("reports nothing once every capability is enabled", () => {
    expect(
      missingCapabilities(["PUSH_NOTIFICATIONS", "APP_GROUPS", "SIRIKIT"], app),
    ).toEqual([]);
  });

  test("each extension needs only app groups", () => {
    for (const target of extensions) {
      expect(missingCapabilities([], target)).toEqual(["APP_GROUPS"]);
      expect(missingCapabilities(["APP_GROUPS"], target)).toEqual([]);
    }
  });
});

describe("missingPortalCapabilities", () => {
  test("the app needs time-sensitive notifications, WeatherKit and MusicKit from the portal", () => {
    expect(missingPortalCapabilities([], app)).toEqual([
      "USERNOTIFICATIONS_TIMESENSITIVE",
      "WEATHER_KIT",
      "MUSIC_KIT",
    ]);
  });

  test("reports only the portal capabilities still absent, in order", () => {
    expect(
      missingPortalCapabilities(["USERNOTIFICATIONS_TIMESENSITIVE"], app),
    ).toEqual(["WEATHER_KIT", "MUSIC_KIT"]);
    expect(missingPortalCapabilities(["WEATHER_KIT"], app)).toEqual([
      "USERNOTIFICATIONS_TIMESENSITIVE",
      "MUSIC_KIT",
    ]);
    expect(
      missingPortalCapabilities(
        ["MUSIC_KIT", "USERNOTIFICATIONS_TIMESENSITIVE"],
        app,
      ),
    ).toEqual(["WEATHER_KIT"]);
  });

  test("the app needs nothing more once every portal capability is on", () => {
    expect(
      missingPortalCapabilities(
        ["MUSIC_KIT", "WEATHER_KIT", "USERNOTIFICATIONS_TIMESENSITIVE"],
        app,
      ),
    ).toEqual([]);
  });

  test("extensions need nothing from the portal", () => {
    for (const target of extensions) {
      expect(missingPortalCapabilities([], target)).toEqual([]);
    }
  });
});

describe("entitlementProblems", () => {
  test("a correct signed app has no problems", () => {
    expect(entitlementProblems(signedApp())).toEqual([]);
    expect(
      entitlementProblems(signedApp(), { signed: true, target: app }),
    ).toEqual([]);
  });

  test("a correct signed extension has no problems", () => {
    for (const target of extensions) {
      expect(
        entitlementProblems(signedExtension(target.bundleIdentifier), {
          target,
        }),
      ).toEqual([]);
    }
  });

  test("a correct unsigned app without signing keys has no problems", () => {
    expect(
      entitlementProblems(
        {
          "aps-environment": "development",
          [GROUPS]: [APP_GROUP],
          [WEATHERKIT]: true,
        },
        { signed: false },
      ),
    ).toEqual([]);
  });

  test("reports an entitlement outside the allowed set", () => {
    expect(
      entitlementProblems({
        ...signedApp(),
        "com.apple.developer.siri": true,
      }),
    ).toEqual(["unexpected entitlement com.apple.developer.siri"]);
  });

  test("reports the app's missing push environment", () => {
    expect(
      entitlementProblems(without(signedApp(), "aps-environment")),
    ).toContain("missing aps-environment");
  });

  test("reports the app's missing app group", () => {
    expect(entitlementProblems(without(signedApp(), GROUPS))).toContain(
      `missing ${GROUPS}`,
    );
  });

  test("reports the app's missing WeatherKit entitlement", () => {
    expect(entitlementProblems(without(signedApp(), WEATHERKIT))).toEqual([
      `missing ${WEATHERKIT}`,
    ]);
  });

  test("time-sensitive notifications are optional on the app", () => {
    expect(
      entitlementProblems(
        without(
          signedApp(),
          "com.apple.developer.usernotifications.time-sensitive",
        ),
      ),
    ).toEqual([]);
  });

  test("reports an extension's missing app group", () => {
    for (const target of extensions) {
      expect(
        entitlementProblems(
          without(signedExtension(target.bundleIdentifier), GROUPS),
          { target },
        ),
      ).toContain(`missing ${GROUPS}`);
    }
  });

  test("push and time-sensitive entitlements are unexpected on an extension", () => {
    for (const target of extensions) {
      const problems = entitlementProblems(
        {
          ...signedExtension(target.bundleIdentifier),
          "aps-environment": "production",
          "com.apple.developer.usernotifications.time-sensitive": true,
        },
        { target },
      );
      expect(sorted(problems)).toEqual([
        "unexpected entitlement aps-environment",
        "unexpected entitlement com.apple.developer.usernotifications.time-sensitive",
      ]);
    }
  });

  test("WeatherKit is unexpected on an extension", () => {
    for (const target of extensions) {
      expect(
        entitlementProblems(
          { ...signedExtension(target.bundleIdentifier), [WEATHERKIT]: true },
          { target },
        ),
      ).toEqual([`unexpected entitlement ${WEATHERKIT}`]);
    }
  });

  test("a signed build must not allow debugging", () => {
    const problems = entitlementProblems({
      ...signedApp(),
      "get-task-allow": true,
    });
    expect(problems.length).toBeGreaterThan(0);
    for (const target of extensions) {
      expect(
        entitlementProblems(
          {
            ...signedExtension(target.bundleIdentifier),
            "get-task-allow": true,
          },
          { target },
        ).length,
      ).toBeGreaterThan(0);
    }
  });

  test("a signed build needs get-task-allow present as false", () => {
    expect(
      entitlementProblems(without(signedApp(), "get-task-allow")).length,
    ).toBeGreaterThan(0);
  });

  test("a signed app must use the production push environment", () => {
    expect(
      entitlementProblems({
        ...signedApp(),
        "aps-environment": "development",
      }).length,
    ).toBeGreaterThan(0);
  });

  test("an unsigned build skips the debugging and push-environment checks", () => {
    expect(
      entitlementProblems(
        {
          ...signedApp(),
          "get-task-allow": true,
          "aps-environment": "development",
        },
        { signed: false },
      ),
    ).toEqual([]);
  });

  test.each<[string, unknown]>([
    ["a bare string", APP_GROUP],
    ["an empty array", []],
    ["the wrong group", ["group.com.denizlg24.dashboard"]],
    ["an extra group", [APP_GROUP, "group.com.denizlg24.hours"]],
  ])("rejects an app group value that is %s", (_label, value) => {
    expect(
      entitlementProblems({ ...signedApp(), [GROUPS]: value }).length,
    ).toBeGreaterThan(0);
    expect(
      entitlementProblems(
        { ...signedExtension(widgets.bundleIdentifier), [GROUPS]: value },
        { target: widgets },
      ).length,
    ).toBeGreaterThan(0);
  });
});

const base64urlDecode = (part: string) =>
  Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64");

describe("createAscToken", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const now = 1_765_000_000_789;
  const token = createAscToken({
    keyId: "KEY1234567",
    issuerId: "57246542-96fe-1a63-e053-0824d011072a",
    privateKey: pem,
    now,
  });
  const parts = token.split(".");

  test("is a three-part base64url JWT", () => {
    expect(parts).toHaveLength(3);
    for (const part of parts) {
      expect(part).toMatch(/^[A-Za-z0-9_-]+$/);
    }
  });

  test("carries an ES256 header naming the key", () => {
    expect(
      JSON.parse(base64urlDecode(parts[0] ?? "").toString("utf8")),
    ).toEqual({
      alg: "ES256",
      kid: "KEY1234567",
      typ: "JWT",
    });
  });

  test("claims the issuer and the App Store Connect audience for 15 minutes", () => {
    const payload: unknown = JSON.parse(
      base64urlDecode(parts[1] ?? "").toString("utf8"),
    );
    expect(payload).toMatchObject({
      iss: "57246542-96fe-1a63-e053-0824d011072a",
      aud: "appstoreconnect-v1",
      iat: 1_765_000_000,
      exp: 1_765_000_900,
    });
  });

  test("is signed by the given key", () => {
    const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`);
    const signature = base64urlDecode(parts[2] ?? "");
    expect(signature).toHaveLength(64);
    expect(
      verify(
        "sha256",
        signingInput,
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        signature,
      ),
    ).toBe(true);
  });

  test("defaults the issue time to the current clock", () => {
    const before = Math.floor(Date.now() / 1000);
    const fresh = createAscToken({
      keyId: "K",
      issuerId: "I",
      privateKey: pem,
    });
    const after = Math.floor(Date.now() / 1000);
    const payload: unknown = JSON.parse(
      base64urlDecode(fresh.split(".")[1] ?? "").toString("utf8"),
    );
    const iat =
      payload !== null && typeof payload === "object" && "iat" in payload
        ? payload.iat
        : undefined;
    expect(typeof iat).toBe("number");
    if (typeof iat !== "number") return;
    expect(iat).toBeGreaterThanOrEqual(before);
    expect(iat).toBeLessThanOrEqual(after);
  });
});

const hasOpenssl = (() => {
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasOpenssl)("findCertificate", () => {
  let dir = "";
  const pems: Record<"a" | "b", string> = { a: "", b: "" };

  const derBase64 = (pem: string) =>
    pem
      .replace(/-----BEGIN CERTIFICATE-----/, "")
      .replace(/-----END CERTIFICATE-----/, "")
      .replace(/\s+/g, "");

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "asc-cert-"));
    for (const name of ["a", "b"] as const) {
      execFileSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "ec",
          "-pkeyopt",
          "ec_paramgen_curve:P-256",
          "-nodes",
          "-subj",
          `/CN=jarvis-test-${name}`,
          "-days",
          "1",
          "-keyout",
          join(dir, `${name}.key`),
          "-out",
          join(dir, `${name}.pem`),
        ],
        { stdio: "ignore" },
      );
      pems[name] = readFileSync(join(dir, `${name}.pem`), "utf8");
    }
  });

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  const certificate = (
    id: string,
    certificateContent: string,
  ): AscCertificate => ({
    id,
    certificateType: "DISTRIBUTION",
    certificateContent,
  });

  test("finds the certificate with the same fingerprint as the PEM", () => {
    const candidates = [
      certificate("b", derBase64(pems.b)),
      certificate("a", derBase64(pems.a)),
    ];
    expect(findCertificate(candidates, pems.a)?.id).toBe("a");
    expect(findCertificate(candidates, pems.b)?.id).toBe("b");
  });

  test("returns undefined when no certificate matches", () => {
    expect(
      findCertificate([certificate("b", derBase64(pems.b))], pems.a),
    ).toBeUndefined();
    expect(findCertificate([], pems.a)).toBeUndefined();
  });

  test("returns undefined for garbage certificate content without throwing", () => {
    expect(() =>
      findCertificate([certificate("x", "not a certificate!!")], pems.a),
    ).not.toThrow();
    expect(
      findCertificate([certificate("x", "not a certificate!!")], pems.a),
    ).toBeUndefined();
  });
});
