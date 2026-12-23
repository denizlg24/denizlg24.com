import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { CLOUD_AUTH_ISSUER, OAUTH_RESOURCES } from "@repo/schemas/cloud";
import { z } from "zod";
import { UsageError } from "./errors";

export const CONFIG_KEYS = ["group", "client-id", "api-url", "issuer"] as const;
export type ConfigKey = (typeof CONFIG_KEYS)[number];

const fileConfigSchema = z.object({
  group: z.string().optional(),
  "client-id": z.string().optional(),
  "api-url": z.string().optional(),
  issuer: z.string().optional(),
});
type FileConfig = z.infer<typeof fileConfigSchema>;

export function configDir(): string {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "dz");
}

const configPath = () => join(configDir(), "config.json");

async function readFileConfig(): Promise<FileConfig> {
  const file = Bun.file(configPath());
  if (!(await file.exists())) return {};
  const parsed = fileConfigSchema.safeParse(await file.json());
  return parsed.success ? parsed.data : {};
}

export function isConfigKey(value: string): value is ConfigKey {
  return (CONFIG_KEYS as readonly string[]).includes(value);
}

export async function setConfigValue(
  key: ConfigKey,
  value: string | undefined,
): Promise<void> {
  const current = await readFileConfig();
  const next: FileConfig = { ...current, [key]: value };
  await mkdir(configDir(), { recursive: true });
  await Bun.write(configPath(), `${JSON.stringify(next, null, 2)}\n`);
}

export async function listConfig(): Promise<FileConfig> {
  return readFileConfig();
}

export interface Settings {
  apiUrl: string;
  issuer: string;
  clientId: string | null;
  clientSecret: string | null;
  tokenCommand: string | null;
  githubProfile: string | null;
  githubWorkspace: string | null;
  group: string | null;
}

/** Environment beats the config file; the production issuer and audience are the fallback. */
export async function loadSettings(): Promise<Settings> {
  const file = await readFileConfig();
  const apiUrl = (
    process.env.DZ_API_URL ??
    file["api-url"] ??
    OAUTH_RESOURCES.api
  ).replace(/\/+$/, "");
  const explicitIssuer = process.env.DZ_ISSUER ?? file.issuer;
  const issuer =
    explicitIssuer ??
    (apiUrl === OAUTH_RESOURCES.api ? CLOUD_AUTH_ISSUER : `${apiUrl}/api/auth`);
  return {
    apiUrl,
    issuer: issuer.replace(/\/+$/, ""),
    clientId: process.env.DZ_CLIENT_ID ?? file["client-id"] ?? null,
    clientSecret: process.env.DZ_CLIENT_SECRET ?? null,
    tokenCommand: process.env.DZ_ACCESS_TOKEN_COMMAND || null,
    githubProfile: process.env.DZ_GITHUB_PROFILE || null,
    githubWorkspace: process.env.DZ_GITHUB_WORKSPACE || null,
    group: process.env.DZ_GROUP ?? file.group ?? null,
  };
}

export function requireClientId(settings: Settings): string {
  if (settings.clientId) return settings.clientId;
  throw new UsageError(
    "No client id: set DZ_CLIENT_ID or run `dz config set client-id <id>`",
  );
}
