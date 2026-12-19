import { ACHIEVEMENT_IDS, type Progress } from "./progress";
import type { Dialogue, GameData } from "./types";

export function guideDialogue(progress: Progress, data: GameData): Dialogue {
  const wrapped = data.projects.length - progress.presents.length;
  const first = progress.achievements.length <= 1;
  if (first) {
    return {
      speaker: "Frosty",
      lines: [
        "Welcome to Lopes Hollow! I'm Frosty. I keep an eye on the square.",
        "Deniz lives in the cabin just south of here. He's an AI engineer at Pandora in Copenhagen, and an MSc student at DTU.",
        "Every present hidden around the village holds one of his projects. The library to the east keeps his writing, the post office up north takes letters.",
        "Follow the Trail of Years south-east of the cabin to read his story, one signpost at a time.",
        "Earn achievements to light the ornaments on this tree. Light them all and the star comes on. Good luck!",
      ],
      choices: [
        { label: "Show me the controls", panel: { kind: "help" } },
        { label: "Let's go" },
      ],
    };
  }
  const tips: string[] = [];
  if (wrapped > 0)
    tips.push(
      `${wrapped} present${wrapped === 1 ? " is" : "s are"} still wrapped somewhere in the snow.`,
    );
  const unread = data.timeline.length - progress.signposts.length;
  if (unread > 0)
    tips.push(
      `${unread} signpost${unread === 1 ? "" : "s"} on the Trail of Years still unread.`,
    );
  if (!progress.flags.includes("snowball-hit"))
    tips.push(
      "Those snowmen have been smug all week. A snowball (Space) would sort them out.",
    );
  if (!progress.flags.includes("skated"))
    tips.push(
      "The lake to the north-west is frozen solid. Perfect for skating.",
    );
  if (!progress.flags.includes("letter-sent"))
    tips.push("Deniz reads every letter that reaches the post office.");
  const remaining = ACHIEVEMENT_IDS.length - progress.achievements.length;
  return {
    speaker: "Frosty",
    lines:
      remaining === 0
        ? [
            "The star is lit! Merry Christmas, friend. Deniz will be glad you came all this way.",
          ]
        : [
            `Back again! ${remaining} achievement${remaining === 1 ? "" : "s"} to go before the star lights up.`,
            ...tips.slice(0, 2),
          ],
    choices: [
      { label: "Open the quest log", panel: { kind: "quests" } },
      { label: "Thanks, Frosty" },
    ],
  };
}

export function elfDialogue(progress: Progress, data: GameData): Dialogue {
  const wrapped = data.projects.length - progress.presents.length;
  return {
    speaker: "Pip the elf",
    lines: [
      "Shh, we're busy! Every gift out there is one of Deniz's builds: agents, research tooling, a whole self-hosted cloud running on a Raspberry Pi.",
      wrapped > 0
        ? `${wrapped} still wrapped. Find them in the snow, or peek at the catalogue inside.`
        : "You found every last one. The workshop has never been so tidy.",
    ],
    choices: [
      { label: "Peek at the catalogue", panel: { kind: "workshop" } },
      { label: "Back to work, Pip" },
    ],
  };
}

export function reindeerDialogue(): Dialogue {
  return {
    speaker: "Comet",
    lines: [
      "Hrmf. You want the Trail of Years? It starts by the cabin and runs east, then north.",
      "Every signpost is a chapter: Porto and FEUP, research at INESC TEC, Ocean Informatix, Pandora, DTU, and the handball years before all that.",
    ],
  };
}

export function foxDialogue(petted: boolean): Dialogue {
  return {
    speaker: "Sleepy fox",
    lines: petted
      ? ["*the fox opens one eye, decides you're fine, and goes back to sleep*"]
      : [
          "*you scratch the fox behind the ears*",
          "*it purrs. Foxes don't purr. This one does.*",
        ],
  };
}

export function treeDialogue(progress: Progress): Dialogue {
  const earned = progress.achievements.length;
  const total = ACHIEVEMENT_IDS.length;
  return {
    speaker: "The great tree",
    lines:
      earned >= total
        ? [
            "The star blazes over Lopes Hollow. Every ornament glows. You did it.",
          ]
        : [
            `${earned} of ${total} achievements earned. Each one wakes another ornament.`,
            "Earn them all and the star at the top will shine.",
          ],
    choices: [
      { label: "Open the quest log", panel: { kind: "quests" } },
      { label: "Close" },
    ],
  };
}

export function snowmanDialogue(): Dialogue {
  return {
    speaker: "Snowman",
    lines: [
      "The snowman stares back, smug. It looks like it could use a snowball. (Space)",
    ],
  };
}
