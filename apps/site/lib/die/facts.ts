import { blockName, dieBlocks, neighbours, type PlacedBlock } from "./layout";

const list = new Intl.ListFormat("en", { type: "conjunction" });
const title = (path: string) => {
  const name = blockName(path);
  return name.charAt(0).toUpperCase() + name.slice(1);
};

export function blockFacts(
  blocks: readonly PlacedBlock[],
  die: readonly PlacedBlock[] = dieBlocks,
): { term: string; value: string }[] {
  const [main] = blocks;
  if (!main) return [];
  const lines = blocks.reduce((sum, block) => sum + block.lines, 0);
  const total = die.reduce((sum, block) => sum + block.lines, 0);
  const beside = neighbours(die, main).slice(0, 2);
  return [
    { term: "Area on the die", value: `${lines.toLocaleString("en")} lines` },
    {
      term: "Share of everything here",
      value: `${((lines / total) * 100).toFixed(1)}%`,
    },
    ...(blocks.length > 1
      ? [{ term: "Blocks", value: String(blocks.length) }]
      : []),
    ...(beside.length > 0
      ? [
          {
            term: "Beside it",
            value: list.format(beside.map((block) => title(block.path))),
          },
        ]
      : []),
  ];
}
