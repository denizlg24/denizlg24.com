import type { Pose } from "./camera";
import type { DieStop } from "./engine";
import { dieBlocks, findBlock, type PlacedBlock } from "./layout";

export const HOME_POSE: Pose = {
  camera: [0.1, -1.06, 1.24],
  target: [0, 0, 0],
  focal: 1.42,
  roll: 0.55,
  shift: [0.206, -0.05],
};
export const HOME_POSE_PORTRAIT: Pose = {
  camera: [0.12, -1.1, 2.0],
  target: [0, 0, 0],
  focal: 1.12,
  roll: 0.62,
  shift: [0.04, -0.09],
};

/** Looks down on the whole die, for traces that cross it. */
export const PLAN_POSE: Pose = {
  camera: [-0.05, -0.62, 1.5],
  target: [0, 0, 0],
  focal: 1.25,
  roll: 0.26,
  shift: [0.2, -0.01],
};
export const PLAN_POSE_PORTRAIT: Pose = {
  camera: [-0.05, -0.62, 2.0],
  target: [0, 0, 0],
  focal: 0.72,
  roll: 0.26,
  shift: [0.02, 0.265],
};

/** Leans over one block; small blocks bring the camera closer. */
export function closeUp(block: PlacedBlock, portrait: boolean): Pose {
  const x = block.x + block.w / 2 - 0.5;
  const y = 0.5 - block.y - block.h / 2;
  const reach = 0.24 + Math.max(block.w, block.h) * 0.85;
  return {
    camera: [x - 0.24 * reach, y - 0.78 * reach, 0.92 * reach],
    target: [x, y, 0],
    focal: portrait ? 0.62 : 1.05,
    roll: 0.28,
    shift: portrait ? [0, 0.27] : [0.22, -0.02],
  };
}

/** Whether a close-up fills the frame, so it has to fade out beside the text. */
export function bleeds(block: PlacedBlock): boolean {
  return block.x > 0.2;
}

/** Blocks behind each project, by its id on the site. The first is the main one. */
const PROJECT_BLOCKS: Record<string, readonly string[]> = {
  "69ea166d4941a23c99a4212e": [
    "apps/api",
    "packages/cloud-core",
    "apps/cloud",
    "apps/forge",
    "apps/deploy-agent",
    "apps/storage",
    "apps/status",
    "apps/auth",
    "apps/dz",
  ],
  "6b13c4eb225db381c6d4f2ea": ["apps/stockwatcher", "apps/markets-relay"],
  "695f7aeb06e8928f825e5ffd": ["apps/envoy-cli", "apps/envoy"],
  "6b3224f1fe7b2dc80c6abc79": [
    "apps/macros-mobile",
    "apps/macros",
    "apps/nutrition",
    "packages/macros-core",
  ],
  "6b3224fcfe7b2dc80c6abc7f": ["apps/latex", "packages/latex-editor"],
  "6b322507fe7b2dc80c6abc84": [
    "apps/llm-gateway",
    "apps/ai-gateway",
    "packages/llm-core",
  ],
};

type Die = readonly PlacedBlock[];

export function projectBlocks(id: string, die: Die = dieBlocks): PlacedBlock[] {
  return placed(PROJECT_BLOCKS[id] ?? [], die);
}

/** Where the camera goes for a project, if any of it is on the die. */
export function projectStop(id: string, die: Die = dieBlocks): DieStop | null {
  const lit = projectBlocks(id, die);
  const [main] = lit;
  if (!main) return null;
  const wide = lit.length > 4;
  return {
    pose: wide ? PLAN_POSE : closeUp(main, false),
    portrait: wide ? PLAN_POSE_PORTRAIT : closeUp(main, true),
    lit,
    bleeds: !wide && bleeds(main),
  };
}

export function projectOf(path: string): string | undefined {
  return Object.entries(PROJECT_BLOCKS).find(([, paths]) =>
    paths.includes(path),
  )?.[0];
}

const MODEL_BLOCKS = [
  "apps/llm-gateway",
  "apps/ai-gateway",
  "packages/llm-core",
  "apps/mcp",
  "apps/agent-runner",
  "apps/agent-canvas",
  "apps/sandbox",
  "apps/browser",
  "apps/speech",
  "apps/jarvis-mobile",
];

/** Everything here that runs, serves or talks to a model. */
export function modelBlocks(die: Die = dieBlocks): PlacedBlock[] {
  return placed(MODEL_BLOCKS, die);
}

function placed(paths: readonly string[], die: Die): PlacedBlock[] {
  return paths
    .map((path) => findBlock(path, die))
    .filter((block) => block !== undefined);
}
