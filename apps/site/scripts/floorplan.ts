/**
 * Counts the monorepo's code per app and package: `bun run die:floorplan`.
 * With `--publish <file>` it writes the count as the live site reads it, naming
 * the commit it was taken at.
 */
import { parseArgs } from "node:util";
import { $ } from "bun";

const root = `${import.meta.dir}/../../..`;
const CODE =
  /\.(ts|tsx|mts|js|mjs|cjs|css|go|rs|py|swift|kt|kts|sh|sql|tf|metal)$/;
const GENERATED =
  /(\.gen\.|\.generated\.|\.min\.|\/generated\/|\/vendor\/|\/drizzle\/meta\/|\/public\/|routeTree)/;

const files = (await $`git -C ${root} ls-files apps packages`.quiet().text())
  .split("\n")
  .filter((file) => CODE.test(file) && !GENERATED.test(file));

const lines = new Map<string, number>();
for (const file of files) {
  const [area, name] = file.split("/");
  const path = `${area}/${name}`;
  // The site would otherwise redraw itself whenever it is edited.
  if (path === "apps/site") continue;
  const text = await Bun.file(`${root}/${file}`).text();
  lines.set(path, (lines.get(path) ?? 0) + text.split("\n").length);
}

const packageDirs = new Map<string, string>();
const manifests = new Map<string, Record<string, string>>();
for (const path of lines.keys()) {
  const manifest = Bun.file(`${root}/${path}/package.json`);
  if (!(await manifest.exists())) continue;
  const {
    name,
    dependencies = {},
    devDependencies = {},
  } = await manifest.json();
  packageDirs.set(name, path);
  manifests.set(path, { ...dependencies, ...devDependencies });
}

const blocks = [...lines]
  .filter(([, count]) => count > 250)
  .sort((a, b) => b[1] - a[1])
  .map(([path, count]) => ({
    path,
    lines: count,
    uses: Object.keys(manifests.get(path) ?? {})
      .map((name) => packageDirs.get(name))
      .filter((dir) => dir !== undefined && (lines.get(dir) ?? 0) > 250)
      .sort(),
  }));

const { values } = parseArgs({ options: { publish: { type: "string" } } });
if (values.publish) {
  const [commit, date] = (
    await $`git -C ${root} log -1 --format=%H%n%cI`.quiet().text()
  )
    .trim()
    .split("\n");
  await Bun.write(values.publish, JSON.stringify({ commit, date, blocks }));
} else {
  await Bun.write(
    `${import.meta.dir}/../lib/die/floorplan.json`,
    `${JSON.stringify(blocks, null, 2)}\n`,
  );
}
console.log(
  `${blocks.length} blocks, ${blocks.reduce((sum, block) => sum + block.lines, 0)} lines`,
);
