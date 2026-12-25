const STREAM_SCHEMAS = {
  "packages/schemas/src/stream/index.ts": "@repo/schemas/stream",
  "packages/schemas/src/stream/sports.ts": "@repo/schemas/stream/sports",
};

async function grepHead(
  expression: string,
  paths: string[],
): Promise<string[] | null> {
  const result = Bun.spawn(
    ["git", "grep", "-l", "-z", "-E", "-e", expression, "HEAD", "--", ...paths],
    { stdout: "pipe", stderr: "inherit" },
  );
  const stdout = await new Response(result.stdout).text();
  const status = await result.exited;
  if (status > 1) return null;
  return stdout
    .split("\0")
    .filter(Boolean)
    .map((path) => path.replace(/^HEAD:/, ""));
}

/**
 * Stream schemas are leaf exports of the shared package. If a relative import
 * or re-export links them to another schema, fall back to package-level impact.
 */
export async function scopedSchemaImporters(
  changed: readonly string[],
): Promise<Map<string, string[]>> {
  const scopes = Object.entries(STREAM_SCHEMAS).filter(([path]) =>
    changed.includes(path),
  );
  if (!scopes.length) return new Map();

  const quote = "[\x22\x27\x60]";
  const nonQuote = "[^\x22\x27\x60]";
  const links = await grepHead(
    `${quote}[.]\\.?/(${nonQuote}+/)?(stream|sports)(/${nonQuote}*)?([.][cm]?[jt]sx?)?${quote}`,
    ["packages/schemas/src"],
  );
  if (links === null || links.length > 0) return new Map();

  const imports = await Promise.all(
    scopes.map(async ([path, specifier]) => {
      const files = await grepHead(`${quote}${specifier}${quote}`, [
        "*.ts",
        "*.tsx",
        "*.mts",
        "*.cts",
        "*.js",
        "*.jsx",
        "*.mjs",
        "*.cjs",
      ]);
      return { path, files };
    }),
  );
  return new Map(
    imports.flatMap(({ path, files }) =>
      files ? [[path, files] as const] : [],
    ),
  );
}
