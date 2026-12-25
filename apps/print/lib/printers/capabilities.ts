import { PAPERS, type Paper, paperSchema } from "@/lib/contract";
import {
  type Attributes,
  numbers,
  ranges,
  resolutions,
  texts,
} from "@/lib/ipp/encoding";

export interface Capabilities {
  formats: string[];
  color: boolean;
  doubleSided: boolean;
  papers: Paper[];
  maxCopies: number;
  scaling: string[];
  colorModes: string[];
  /** Dots per inch for rasters. */
  resolution: number;
  rasterTypes: string[];
  /** How the back of a sheet has to be turned in a raster. */
  sheetBack: string;
}

export interface PrinterStatus {
  problems: string[];
  warnings: string[];
  supplies: { name: string; level: number }[];
}

export interface PrinterDescription {
  uuid: string | null;
  model: string | null;
  capabilities: Capabilities;
  status: PrinterStatus;
}

const PDF = "application/pdf";
const PWG = "image/pwg-raster";
const URF = "image/urf";

/** The format to send, best first; null when we can make none it reads. */
export function formatFor({
  formats,
}: Pick<Capabilities, "formats">): typeof PDF | typeof PWG | typeof URF | null {
  if (formats.includes(PDF)) return PDF;
  if (formats.includes(PWG)) return PWG;
  if (formats.includes(URF)) return URF;
  return null;
}

/** Beyond this a page takes long to render and send, for no visible gain. */
const BEST_DPI = 300;

function rasterResolution(attributes: Attributes): number {
  const fromPwg = resolutions(
    attributes,
    "pwg-raster-document-resolution-supported",
  )
    .filter(({ x, y }) => x === y)
    .map(({ x }) => x);
  // "RS300-600" lists what Apple raster may use.
  const fromUrf = texts(attributes, "urf-supported")
    .filter((entry) => /^RS\d/.test(entry))
    .flatMap((entry) => entry.slice(2).split("-").map(Number));
  const supported = (fromPwg.length > 0 ? fromPwg : fromUrf).sort(
    (a, b) => a - b,
  );
  return (
    supported.find((dpi) => dpi >= BEST_DPI) ?? supported.at(-1) ?? BEST_DPI
  );
}

const PROBLEMS: Record<string, string> = {
  "media-empty": "Out of paper",
  "media-needed": "Out of paper",
  "input-tray-missing": "The paper tray is missing",
  "media-jam": "Paper is jammed",
  "cover-open": "A cover is open",
  "door-open": "A door is open",
  "interlock-open": "A cover is open",
  "marker-supply-empty": "Out of ink",
  "toner-empty": "Out of toner",
  "marker-supply-missing": "An ink cartridge is missing",
  "marker-waste-full": "The waste ink container is full",
  "output-area-full": "The output tray is full",
  "output-tray-missing": "The output tray is missing",
  "fuser-over-temp": "It is too hot and has to cool down",
  paused: "Paused on the printer itself",
  shutdown: "Switched off",
};
const WARNINGS: Record<string, string> = {
  "media-low": "Paper is running low",
  "marker-supply-low": "Ink is running low",
  "toner-low": "Toner is running low",
  "marker-waste-almost-full": "The waste ink container is almost full",
  "output-area-almost-full": "The output tray is almost full",
};
const STOPPED = 5;

function readStatus(attributes: Attributes): PrinterStatus {
  const reasons = texts(attributes, "printer-state-reasons").map((reason) => ({
    key: reason.replace(/-(report|warning|error)$/, ""),
    minor: /-(report|warning)$/.test(reason),
  }));
  const problems = new Set<string>();
  const warnings = new Set<string>();
  for (const { key, minor } of reasons) {
    const problem = PROBLEMS[key];
    const warning = WARNINGS[key];
    if (problem) (minor ? warnings : problems).add(problem);
    else if (warning) warnings.add(warning);
  }
  if (
    problems.size === 0 &&
    numbers(attributes, "printer-state")[0] === STOPPED
  ) {
    problems.add("Stopped. Its own screen should say why");
  }
  const names = texts(attributes, "marker-names");
  const supplies = numbers(attributes, "marker-levels").flatMap(
    (level, index) => {
      const name = names[index];
      // Negative levels mean the printer does not know.
      return name && level >= 0 && level <= 100 ? [{ name, level }] : [];
    },
  );
  return { problems: [...problems], warnings: [...warnings], supplies };
}

export function describePrinter(attributes: Attributes): PrinterDescription {
  const media = texts(attributes, "media-supported");
  const papers = paperSchema.options.filter((paper) =>
    media.includes(PAPERS[paper].keyword),
  );
  const copies = ranges(attributes, "copies-supported")[0];
  const colorModes = texts(attributes, "print-color-mode-supported");
  const [makeAndModel] = texts(attributes, "printer-make-and-model");
  return {
    uuid: texts(attributes, "printer-uuid")[0] ?? null,
    model: makeAndModel ?? null,
    capabilities: {
      formats: texts(attributes, "document-format-supported"),
      color:
        attributes.get("color-supported")?.[0] === true ||
        colorModes.includes("color"),
      doubleSided: texts(attributes, "sides-supported").includes(
        "two-sided-long-edge",
      ),
      papers: papers.length > 0 ? papers : ["a4"],
      maxCopies: copies?.high ?? 1,
      scaling: texts(attributes, "print-scaling-supported"),
      colorModes,
      resolution: rasterResolution(attributes),
      rasterTypes: [
        ...texts(attributes, "pwg-raster-document-type-supported"),
        ...texts(attributes, "urf-supported"),
      ],
      sheetBack:
        texts(attributes, "pwg-raster-document-sheet-back")[0] ?? "normal",
    },
    status: readStatus(attributes),
  };
}
