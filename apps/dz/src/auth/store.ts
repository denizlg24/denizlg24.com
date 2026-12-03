import { chmod, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { configDir } from "../config";

export const storedSessionSchema = z.object({
  issuer: z.string(),
  clientId: z.string(),
  resource: z.string(),
  refreshToken: z.string().min(1),
  accessToken: z.string().min(1),
  accessTokenExpiresAt: z.number(),
});
export type StoredSession = z.infer<typeof storedSessionSchema>;

const KEYCHAIN_SERVICE = "dz";
const USE_KEYCHAIN =
  process.platform === "darwin" && process.env.DZ_KEYCHAIN !== "0";

const credentialsPath = () => join(configDir(), "credentials.json");

async function security(
  args: string[],
): Promise<{ ok: boolean; stdout: string }> {
  try {
    const proc = Bun.spawn(["security", ...args], {
      stdout: "pipe",
      stderr: "ignore",
    });
    const stdout = await new Response(proc.stdout).text();
    return { ok: (await proc.exited) === 0, stdout: stdout.trim() };
  } catch {
    return { ok: false, stdout: "" };
  }
}

// `security -i` reads commands from stdin, which keeps the token out of argv
// (visible in the process list). Base64 keeps quotes out of its tokenizer.
async function securityStdin(command: string): Promise<boolean> {
  try {
    const proc = Bun.spawn(["security", "-i"], {
      stdin: "pipe",
      stdout: "ignore",
      stderr: "ignore",
    });
    proc.stdin.write(`${command}\n`);
    await proc.stdin.end();
    return (await proc.exited) === 0;
  } catch {
    return false;
  }
}

function parseSession(raw: string): StoredSession | null {
  const text = raw.startsWith("{")
    ? raw
    : Buffer.from(raw, "base64").toString("utf8");
  try {
    const parsed = storedSessionSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function readFileSession(): Promise<StoredSession | null> {
  const file = Bun.file(credentialsPath());
  return (await file.exists()) ? parseSession(await file.text()) : null;
}

async function writeFileSession(session: StoredSession): Promise<void> {
  await mkdir(configDir(), { recursive: true });
  const path = credentialsPath();
  await Bun.write(path, JSON.stringify(session), { mode: 0o600 });
  await chmod(path, 0o600);
}

/** The keychain when `security` is there to use, else a 0600 file under the config directory. */
export async function loadSession(
  issuer: string,
): Promise<StoredSession | null> {
  if (USE_KEYCHAIN) {
    const found = await security([
      "find-generic-password",
      "-s",
      KEYCHAIN_SERVICE,
      "-a",
      issuer,
      "-w",
    ]);
    if (found.ok) return parseSession(found.stdout);
  }
  const fromFile = await readFileSession();
  return fromFile?.issuer === issuer ? fromFile : null;
}

export async function saveSession(session: StoredSession): Promise<void> {
  if (USE_KEYCHAIN) {
    const secret = Buffer.from(JSON.stringify(session), "utf8").toString(
      "base64",
    );
    const saved =
      /^[\w.:/-]+$/.test(session.issuer) &&
      (await securityStdin(
        `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${session.issuer} -w ${secret}`,
      ));
    if (saved) {
      await rm(credentialsPath(), { force: true });
      return;
    }
  }
  await writeFileSession(session);
}

export async function clearSession(issuer: string): Promise<void> {
  if (USE_KEYCHAIN) {
    await security([
      "delete-generic-password",
      "-s",
      KEYCHAIN_SERVICE,
      "-a",
      issuer,
    ]);
  }
  await rm(credentialsPath(), { force: true });
}
