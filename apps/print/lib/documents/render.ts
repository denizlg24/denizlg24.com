import "server-only";

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { type JobOptions, PAPERS } from "@/lib/contract";
import type { OutgoingAttribute } from "@/lib/ipp/encoding";
import { parsePages } from "@/lib/pages";
import { type Capabilities, formatFor } from "@/lib/printers/capabilities";
import { limiter, run, withWorkspace } from "./command";
import { DocumentError } from "./convert";

export interface RenderedJob {
  format: string;
  document: Buffer;
  attributes: OutgoingAttribute[];
}

const rendering = limiter(1);
const points = (millimetres: number) => (millimetres / 25.4) * 72;

/** Ghostscript's raster settings, by PWG name. */
const GRAY = { space: "18", bits: "8" };
const COLOR = { space: "19", bits: "24" };
const SHEET_BACK: Record<string, string> = {
  flipped: "Flipped",
  "manual-tumble": "ManualTumble",
  rotated: "Rotated",
};

export function jobAttributes(
  options: JobOptions,
  capabilities: Capabilities,
  landscape: boolean,
): OutgoingAttribute[] {
  const color = options.color && capabilities.color;
  const mode = color
    ? "color"
    : ["monochrome", "auto-monochrome"].find((name) =>
        capabilities.colorModes.includes(name),
      );
  const scaling = ["fit", "auto-fit"].find((name) =>
    capabilities.scaling.includes(name),
  );
  const attributes: OutgoingAttribute[] = [
    { name: "media", tag: "keyword", value: PAPERS[options.paper].keyword },
  ];
  if (options.copies > 1 && capabilities.maxCopies >= options.copies) {
    attributes.push({ name: "copies", tag: "integer", value: options.copies });
  }
  if (capabilities.doubleSided) {
    attributes.push({
      name: "sides",
      tag: "keyword",
      value: !options.doubleSided
        ? "one-sided"
        : landscape
          ? "two-sided-short-edge"
          : "two-sided-long-edge",
    });
  }
  if (mode && capabilities.colorModes.includes(mode)) {
    attributes.push({ name: "print-color-mode", tag: "keyword", value: mode });
  }
  if (scaling) {
    attributes.push({ name: "print-scaling", tag: "keyword", value: scaling });
  }
  return attributes;
}

/** Turns a kept PDF into what this printer reads, for these options. */
export function renderJob(
  document: { pdf: Buffer; pages: number; landscape: boolean },
  options: JobOptions,
  capabilities: Capabilities,
): Promise<RenderedJob> {
  const format = formatFor(capabilities);
  if (!format) {
    throw new DocumentError("This printer can’t read anything we can send it.");
  }
  const pages = options.pages && parsePages(options.pages, document.pages);
  // A printer that can't repeat a job gets every copy in the document.
  const repeat = capabilities.maxCopies >= options.copies ? 1 : options.copies;
  const color = options.color && capabilities.color;
  const { width, height } = PAPERS[options.paper];

  return rendering(() =>
    withWorkspace(async (home) => {
      const source = join(home, "source.pdf");
      const chosen = join(home, "chosen.pdf");
      const output = join(home, "output");
      await writeFile(source, document.pdf);
      const selection = pages ? pages.join(",") : "1-z";
      const each = [source, selection];
      const count = pages ? pages.length : document.pages;
      // Each copy starts on a fresh sheet.
      const filler =
        repeat > 1 && options.doubleSided && count % 2 === 1
          ? ["blank.pdf", "1"]
          : [];
      if (filler.length > 0) {
        await run(
          "gs",
          [
            "-q",
            "-dBATCH",
            "-dNOPAUSE",
            "-dSAFER",
            "-sDEVICE=pdfwrite",
            `-dDEVICEWIDTHPOINTS=${points(width)}`,
            `-dDEVICEHEIGHTPOINTS=${points(height)}`,
            "-sOutputFile=blank.pdf",
            "-c",
            "showpage",
          ],
          { home },
        );
      }
      const copies = Array.from({ length: repeat }, () => [...each, ...filler]);
      await run(
        "qpdf",
        [
          "--empty",
          "--warning-exit-0",
          "--pages",
          ...copies.flat(),
          "--",
          chosen,
        ],
        { home },
      );

      const attributes = jobAttributes(
        options,
        capabilities,
        document.landscape,
      );
      const fits = attributes.some(({ name }) => name === "print-scaling");
      if (format === "application/pdf" && fits) {
        return { format, document: await readFile(chosen), attributes };
      }

      const paper = [
        "-q",
        "-dBATCH",
        "-dNOPAUSE",
        "-dSAFER",
        `-dDEVICEWIDTHPOINTS=${points(width)}`,
        `-dDEVICEHEIGHTPOINTS=${points(height)}`,
        "-dFIXEDMEDIA",
        "-dPDFFitPage",
      ];
      const { space, bits } = color ? COLOR : GRAY;
      const turned = SHEET_BACK[capabilities.sheetBack];
      const device =
        format === "application/pdf"
          ? ["-sDEVICE=pdfwrite"]
          : format === "image/pwg-raster"
            ? [
                "-sDEVICE=pwgraster",
                `-r${capabilities.resolution}`,
                `-dcupsColorSpace=${space}`,
                "-dcupsBitsPerColor=8",
                `-dcupsBitsPerPixel=${bits}`,
                "-dcupsColorOrder=0",
                ...(options.doubleSided && capabilities.doubleSided
                  ? [
                      "-dDuplex=true",
                      `-dTumble=${document.landscape}`,
                      ...(turned ? [`-scupsBackSide=${turned}`] : []),
                    ]
                  : []),
              ]
            : [
                `-sDEVICE=${color ? "urfrgb" : "urfgray"}`,
                `-r${capabilities.resolution}`,
              ];
      await run("gs", [...paper, ...device, `-sOutputFile=${output}`, chosen], {
        home,
        timeoutMs: 300_000,
      });
      const rendered = await readFile(output);
      if (format === "image/urf") {
        // Ghostscript leaves the page count, bytes 8 to 11, at zero.
        rendered.writeUInt32BE(
          (count + (filler.length > 0 ? 1 : 0)) * repeat,
          8,
        );
      }
      return { format, document: rendered, attributes };
    }),
  );
}
