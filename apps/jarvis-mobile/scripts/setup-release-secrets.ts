/**
 * Copies the Apple signing material from the root `.env.ios` into the
 * `jarvis-release` GitHub environment that the TestFlight job reads. The
 * distribution certificate is the team's, the same one Macros signs with.
 * Values go to `gh` on stdin and are never printed.
 *
 *   bun apps/jarvis-mobile/scripts/setup-release-secrets.ts [path/to/.env.ios]
 *
 * Needs a `gh` login allowed to write environment secrets.
 */
import { join } from "node:path";

const file = process.argv[2] ?? join(import.meta.dir, "../../../.env.ios");
const raw = await Bun.file(file).text();

const env: Record<string, string> = {};
for (const chunk of raw.split(/\n(?=[A-Z0-9_]+=)/)) {
  const equals = chunk.indexOf("=");
  if (equals < 0) continue;
  const key = chunk.slice(0, equals).split("\n").pop() ?? "";
  const rest = chunk.slice(equals + 1);
  // Quoted values span lines (PEM keys); a comment may follow the closing quote.
  env[key] = rest.startsWith('"')
    ? rest.slice(1, rest.indexOf('"', 1))
    : (rest.split("\n")[0] ?? "").trim();
}

const SECRETS: Record<string, string> = {
  APPLE_TEAM_ID: "APPLE_TEAM_ID",
  APPLE_ASC_KEY_ID: "APPLE_ASC_KEY_ID",
  APPLE_ASC_ISSUER_ID: "APPLE_ASC_ISSUER_ID",
  APPLE_ASC_PRIVATE_KEY: "APPLE_ASC_PRIVATE_KEY",
  JARVIS_IOS_DIST_CERT_P12: "MACROS_IOS_DIST_CERT_P12",
  JARVIS_IOS_DIST_CERT_PASSWORD: "MACROS_IOS_DIST_CERT_PASSWORD",
};

// Bun loads the root .env, whose GITHUB_TOKEN is the apps' narrow token; gh
// prefers it over the keyring login and is then refused environment secrets.
const { GITHUB_TOKEN: _apps, GH_TOKEN: _override, ...ghEnv } = process.env;

let failed = false;
for (const [target, source] of Object.entries(SECRETS)) {
  const value = env[source];
  if (!value) {
    console.log(`${target}: ${source} is missing from ${file}`);
    failed = true;
    continue;
  }
  const result = Bun.spawnSync(
    ["gh", "secret", "set", target, "--env", "jarvis-release"],
    { stdin: new TextEncoder().encode(value), env: ghEnv },
  );
  const ok = result.exitCode === 0;
  failed ||= !ok;
  console.log(`${target}: ${ok ? "set" : result.stderr.toString().trim()}`);
}
if (failed) process.exit(1);
