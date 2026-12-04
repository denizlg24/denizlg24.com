import { mkdir } from "node:fs/promises";

const TARGETS = [
  { target: "bun-darwin-arm64", suffix: "darwin-arm64" },
  { target: "bun-linux-arm64", suffix: "linux-arm64" },
  { target: "bun-linux-x64", suffix: "linux-x64" },
] as const;

const host = `${process.platform}-${process.arch}`;
const all = process.argv.includes("--all");

await mkdir("dist", { recursive: true });

for (const { target, suffix } of TARGETS) {
  if (!all && suffix !== host) continue;
  const outfile = all ? `dist/dz-${suffix}` : "dist/dz";
  const result = await Bun.build({
    entrypoints: ["src/index.ts"],
    compile: { target, outfile },
    minify: true,
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log.message);
    process.exit(1);
  }
  console.log(outfile);
}
