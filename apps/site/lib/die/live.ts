import { z } from "zod";
import { dieBlocks, growDie, type PlacedBlock } from "./layout";

/** Written by `.github/workflows/die.yml` after every push to main. */
const COUNT_URL =
  "https://github.com/denizlg24/denizlg24.com/releases/download/die/floorplan.json";

const countSchema = z.object({
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  date: z.iso.datetime({ offset: true }),
  blocks: z
    .array(
      z.object({
        path: z.string().regex(/^(apps|packages)\/[\w.-]+$/),
        lines: z.number().int().positive(),
        uses: z.array(z.string()),
      }),
    )
    .min(1),
});

export interface Die {
  blocks: PlacedBlock[];
  lines: number;
  /** The commit it was counted at; null for the die in this repository. */
  counted: { commit: string; date: string } | null;
}

function asDie(blocks: PlacedBlock[], counted: Die["counted"]): Die {
  return {
    blocks,
    lines: blocks.reduce((sum, block) => sum + block.lines, 0),
    counted,
  };
}

/** The die as big as the code on GitHub, or the committed one without it. */
export async function getDie(): Promise<Die> {
  if (process.env.SITE_CONTENT === "sample") return asDie(dieBlocks, null);
  try {
    const response = await fetch(COUNT_URL, {
      next: { revalidate: 3_600 },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return asDie(dieBlocks, null);
    const { blocks, commit, date } = countSchema.parse(await response.json());
    return asDie(growDie(blocks), { commit, date });
  } catch {
    return asDie(dieBlocks, null);
  }
}
