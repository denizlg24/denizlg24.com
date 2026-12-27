import type { LatexProjectTemplateId } from "@repo/latex-editor/templates";

export const TEMPLATE_IDS = [
  "letter",
  "article",
  "acm",
  "ieee",
  "lncs",
  "elsevier",
  "thesis",
] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];

export interface Book {
  id: TemplateId;
  source: LatexProjectTemplateId;
  name: string;
  cls: string;
  /** What the format is for, in one line. */
  use: string;
  cloth: string;
  ink: string;
  /** The ground its spread opens on, and the text on it. */
  ground: string;
  groundInk: string;
  /** Colours of the cover's figure. */
  art: string[];
  font: string;
  weight: number;
  /** Evens the seven faces out to one apparent size. */
  scale: number;
  /** Share of the pile's height. */
  thick: number;
  /** Where it sits in the pile, as shares of the width. */
  left: number;
  wide: number;
}

export const BOOKS: readonly Book[] = [
  {
    id: "letter",
    source: "letter",
    name: "Letter",
    cls: "letter",
    use: "Sender, recipient, opening, signature.",
    cloth: "#f4f1fb",
    ink: "#241a45",
    ground: "#ff6f4f",
    groundInk: "#2c0710",
    art: ["#f4f1fb", "#ff6f4f", "#d5ccf2"],
    font: "Libre Caslon Condensed",
    weight: 600,
    scale: 1,
    thick: 0.018,
    left: 0.17,
    wide: 0.6,
  },
  {
    id: "article",
    source: "blank-article",
    name: "Blank Article",
    cls: "article",
    use: "Standard LaTeX, nobody’s formatting in it.",
    cloth: "#c9b6f5",
    ink: "#25124f",
    ground: "#2b1560",
    groundInk: "#e6dcff",
    art: ["#c9b6f5", "#25124f"],
    font: "Poiret One",
    weight: 400,
    scale: 1,
    thick: 0.068,
    left: 0.1,
    wide: 0.7,
  },
  {
    id: "acm",
    source: "acm-sigconf",
    name: "ACM Proceedings",
    cls: "acmart",
    use: "The sigconf layout, ready for review.",
    cloth: "#f0b429",
    ink: "#2b1503",
    ground: "#b8360f",
    groundInk: "#fff3dc",
    art: ["#f0b429", "#2b1503", "#c43d12"],
    font: "Alfa Slab One",
    weight: 400,
    scale: 0.88,
    thick: 0.1,
    left: 0.14,
    wide: 0.76,
  },
  {
    id: "ieee",
    source: "ieee-conference",
    name: "IEEE Conference",
    cls: "IEEEtran",
    use: "Two columns, abstract, keywords, IEEE bibliography.",
    cloth: "#2743d6",
    ink: "#ffffff",
    ground: "#ffd84a",
    groundInk: "#0d1b73",
    art: ["#2743d6", "#8fd0ff", "#ffd84a", "#0d1b73"],
    font: "League Gothic",
    weight: 400,
    scale: 1.42,
    thick: 0.112,
    left: 0.06,
    wide: 0.79,
  },
  {
    id: "lncs",
    source: "springer-lncs",
    name: "Springer LNCS",
    cls: "llncs",
    use: "Lecture Notes in Computer Science.",
    cloth: "#93d3ea",
    ink: "#08303f",
    ground: "#08455c",
    groundInk: "#e2f5fc",
    art: ["#93d3ea", "#08506b", "#f7fbff"],
    font: "Jost Variable",
    weight: 300,
    scale: 1,
    thick: 0.108,
    left: 0.15,
    wide: 0.73,
  },
  {
    id: "elsevier",
    source: "elsevier-article",
    name: "Elsevier Article",
    cls: "elsarticle",
    use: "A preprint in Elsevier’s own class.",
    cloth: "#f2603c",
    ink: "#2c0710",
    ground: "#ffd6a8",
    groundInk: "#5a0f1c",
    art: ["#f2603c", "#2c0710", "#ffd6a8", "#ffffff"],
    font: "Bodoni Moda Variable",
    weight: 700,
    scale: 0.98,
    thick: 0.12,
    left: 0.08,
    wide: 0.84,
  },
  {
    id: "thesis",
    source: "thesis",
    name: "Thesis",
    cls: "report",
    use: "Several files, a first chapter, a bibliography.",
    cloth: "#7a1230",
    ink: "#ffcf87",
    ground: "#ffb39c",
    groundInk: "#4d0a1d",
    art: ["#7a1230", "#ffcf87", "#ff8f7a"],
    font: "Rozha One",
    weight: 400,
    scale: 0.88,
    thick: 0.2,
    left: 0.03,
    wide: 0.9,
  },
];

const byId = new Map(BOOKS.map((book) => [book.id, book]));

export function isTemplateId(value: string): value is TemplateId {
  return (TEMPLATE_IDS as readonly string[]).includes(value);
}

export function bookFor(id: TemplateId): Book {
  const book = byId.get(id);
  if (!book) throw new Error(`Unknown template ${id}`);
  return book;
}

const CLASSES: Record<string, TemplateId> = {
  ieeetran: "ieee",
  llncs: "lncs",
  svproc: "lncs",
  acmart: "acm",
  elsarticle: "elsevier",
  "cas-sc": "elsevier",
  "cas-dc": "elsevier",
  letter: "letter",
  scrlttr2: "letter",
  report: "thesis",
  book: "thesis",
  memoir: "thesis",
  scrreprt: "thesis",
  scrbook: "thesis",
};

/** The binding an imported project gets, from the class its main file loads. */
export function templateForSource(source: string): TemplateId {
  const match = /^[^%\n]*\\documentclass(?:\s*\[[^\]]*\])?\s*\{([^}]+)\}/m.exec(
    source,
  );
  return CLASSES[match?.[1]?.trim().toLowerCase() ?? ""] ?? "article";
}
