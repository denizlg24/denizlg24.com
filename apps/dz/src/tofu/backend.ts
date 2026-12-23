import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { PLATFORM_API_PREFIX } from "@repo/schemas/platform";
import { CliError } from "../errors";
import { OVERRIDE_FILE } from "../terraform/override";

const MARKER =
  "# Written by dz tofu for the length of one run; safe to delete.";

const ADDRESSES = [
  { attribute: "address", variable: "TF_HTTP_ADDRESS" },
  { attribute: "lock_address", variable: "TF_HTTP_LOCK_ADDRESS" },
  { attribute: "unlock_address", variable: "TF_HTTP_UNLOCK_ADDRESS" },
] as const;

/** Attributes that would win over the environment, or carry a credential. */
const REPLACED = new Set<string>([
  ...ADDRESSES.map((entry) => entry.attribute),
  "username",
  "password",
  "headers",
]);

interface Token {
  text: string;
  start: number;
  end: number;
}

const TOKEN =
  /(?<skip>[ \t\r]+|#[^\n]*|\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(?<token>"(?:\\.|[^"\\\n])*"|<<-?(\w+)\n[\s\S]*?\n[ \t]*\3(?=\n|$)|[A-Za-z_][\w-]*|\n|.)/g;

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  for (const match of source.matchAll(TOKEN)) {
    const text = match.groups?.token;
    if (text === undefined) continue;
    tokens.push({ text, start: match.index, end: match.index + text.length });
  }
  return tokens;
}

/** The attributes of a `backend` block whose `{` is at `open`, as source text. */
function blockAttributes(
  source: string,
  tokens: Token[],
  open: number,
): Map<string, string> {
  const attributes = new Map<string, string>();
  let index = open + 1;
  while (index < tokens.length && tokens[index]?.text !== "}") {
    const name = tokens[index]?.text ?? "";
    if (tokens[index + 1]?.text !== "=") {
      index += 1;
      continue;
    }
    let depth = 0;
    let end = index + 2;
    for (; end < tokens.length; end += 1) {
      const text = tokens[end]?.text ?? "";
      if (depth === 0 && (text === "\n" || text === "," || text === "}")) break;
      if (text === "{" || text === "[" || text === "(") depth += 1;
      if (text === "}" || text === "]" || text === ")") depth -= 1;
    }
    const first = tokens[index + 2];
    const last = tokens[end - 1];
    if (first && last) {
      attributes.set(name, source.slice(first.start, last.end));
    }
    index = end;
  }
  return attributes;
}

function findBackend(
  source: string,
): { type: string; attributes: Map<string, string> } | null {
  const tokens = tokenize(source);
  let found: { type: string; attributes: Map<string, string> } | null = null;
  tokens.forEach((token, index) => {
    const type = tokens[index + 1]?.text;
    if (token.text !== "backend" || !type?.startsWith('"')) return;
    if (tokens[index + 2]?.text !== "{") return;
    found = {
      type: type.slice(1, -1),
      attributes: blockAttributes(source, tokens, index + 2),
    };
  });
  return found;
}

const isOverride = (name: string) => /(^|_)override\.(tf|tofu)$/.test(name);

/** The attributes of the module's effective `http` backend, or null. */
async function httpBackend(
  directory: string,
): Promise<Map<string, string> | null> {
  const names = await readdir(directory).catch(() => []);
  const files = names
    .filter((name) => /\.(tf|tofu)$/.test(name) && name !== OVERRIDE_FILE)
    .sort()
    .sort((a, b) => Number(isOverride(a)) - Number(isOverride(b)));
  let effective: ReturnType<typeof findBackend> = null;
  for (const name of files) {
    const file = Bun.file(join(directory, name));
    if (!(await file.exists())) continue;
    effective = findBackend(await file.text()) ?? effective;
  }
  return effective?.type === "http" ? effective.attributes : null;
}

function literal(expression: string): string | null {
  if (!/^"(?:\\.|[^"\\])*"$/.test(expression)) return null;
  if (/(^|[^$])(\$\$)*\$\{/.test(expression)) return null;
  return expression.slice(1, -1);
}

/** The path and query under the API's base URL, when `address` is the API's. */
function platformPath(api: URL, address: string): string | null {
  if (!URL.canParse(address)) return null;
  const url = new URL(address);
  const base = api.pathname.replace(/\/+$/, "");
  if (
    url.origin === api.origin &&
    url.pathname.startsWith(`${base}${PLATFORM_API_PREFIX}/`)
  ) {
    return `${url.pathname.slice(base.length)}${url.search}`;
  }
  if (url.pathname.includes(`${PLATFORM_API_PREFIX}/tfstate/`)) {
    throw new CliError(
      "BACKEND_MISMATCH",
      `The state backend is ${url.origin}, but dz is configured for ${api.origin}`,
    );
  }
  return null;
}

function overrideSource(attributes: [string, string][]): string {
  const width = Math.max(0, ...attributes.map(([name]) => name.length));
  const lines = attributes.map(
    ([name, value]) => `    ${name.padEnd(width)} = ${value}\n`,
  );
  return `${MARKER}\nterraform {\n  backend "http" {\n${lines.join("")}  }\n}\n`;
}

export interface Backend {
  /** TF_HTTP_* variables pointing tofu's backend at the proxy. */
  env: Record<string, string>;
  restore(): Promise<void>;
}

const UNTOUCHED: Backend = { env: {}, restore: async () => {} };

/**
 * Points the module's platform state backend at `proxyUrl` through the
 * environment, which tofu neither stores in `.terraform/` nor in plan files.
 * Arguments written in the backend block beat the environment, so the block is
 * overridden without them for as long as the run lasts.
 */
export async function redirectBackend(options: {
  directory: string;
  apiUrl: string;
  proxyUrl: string;
  credentials: { username: string; password: string };
}): Promise<Backend> {
  const attributes = await httpBackend(options.directory);
  if (!attributes) return UNTOUCHED;
  const api = new URL(options.apiUrl);
  const env: Record<string, string> = {};
  for (const { attribute, variable } of ADDRESSES) {
    const expression = attributes.get(attribute);
    const address =
      expression === undefined ? process.env[variable] : literal(expression);
    if (address === null) {
      if (expression?.includes(`${PLATFORM_API_PREFIX}/tfstate/`)) {
        throw new CliError(
          "BACKEND_UNSUPPORTED",
          `The backend's ${attribute} must be a plain string`,
        );
      }
      continue;
    }
    if (address === undefined) continue;
    const path = platformPath(api, address);
    if (path !== null) env[variable] = `${options.proxyUrl}${path}`;
  }
  if (Object.keys(env).length === 0) return UNTOUCHED;
  env.TF_HTTP_USERNAME = options.credentials.username;
  env.TF_HTTP_PASSWORD = options.credentials.password;

  if (![...attributes.keys()].some((name) => REPLACED.has(name))) {
    return { env, restore: async () => {} };
  }
  const path = join(options.directory, OVERRIDE_FILE);
  const existing = Bun.file(path);
  if (
    (await existing.exists()) &&
    !(await existing.text()).startsWith(MARKER)
  ) {
    throw new CliError(
      "OVERRIDE_CONFLICT",
      `${path} exists and was not written by dz`,
    );
  }
  await Bun.write(
    path,
    overrideSource([...attributes].filter(([name]) => !REPLACED.has(name))),
  );
  return { env, restore: () => rm(path, { force: true }) };
}
