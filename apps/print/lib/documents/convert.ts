import "server-only";

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  extensionOf,
  type PrintableKind,
  printableKind,
} from "@repo/utils/printable";
import { limiter, run, withWorkspace } from "./command";

/** Its message is shown to the person who chose the file. */
export class DocumentError extends Error {}

export interface ConvertedDocument {
  pdf: Buffer;
  pages: number;
  landscape: boolean;
}

const MAX_PAGES = 500;
const converting = limiter(2);

/** Stops a document from fetching what it links to while it is converted. */
const OFFICE_SETTINGS = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>
</oor:items>`;

async function officeToPdf(home: string, input: string): Promise<string> {
  const profile = join(home, "profile");
  await mkdir(join(profile, "user"), { recursive: true });
  await writeFile(
    join(profile, "user", "registrymodifications.xcu"),
    OFFICE_SETTINGS,
  );
  await run(
    "soffice",
    [
      `-env:UserInstallation=file://${profile}`,
      "--headless",
      "--norestore",
      "--convert-to",
      "pdf",
      "--outdir",
      join(home, "out"),
      input,
    ],
    { home, timeoutMs: 120_000 },
  );
  return join(home, "out", "input.pdf");
}

async function imageToPdf(home: string, input: string): Promise<string> {
  const flat = join(home, "flat.jpg");
  const output = join(home, "image.pdf");
  // The first frame only, turned the way the camera was held.
  await run(
    "magick",
    [
      `${input}[0]`,
      "-auto-orient",
      "-background",
      "white",
      "-flatten",
      "-colorspace",
      "sRGB",
      "-resize",
      "5000x5000>",
      "-quality",
      "92",
      flat,
    ],
    { home },
  );
  const size = (
    await run("magick", ["identify", "-format", "%w %h", flat], { home })
  )
    .split(" ")
    .map(Number);
  const wide = (size[0] ?? 0) > (size[1] ?? 0);
  await run(
    "img2pdf",
    [
      "--pagesize",
      wide ? "A4^T" : "A4",
      "--border",
      "8mm",
      "--fit",
      "into",
      "--output",
      output,
      flat,
    ],
    { home },
  );
  return output;
}

async function describe(
  home: string,
  path: string,
): Promise<Omit<ConvertedDocument, "pdf">> {
  const info = await run("pdfinfo", [path], { home });
  const pages = Number(/^Pages:\s+(\d+)/m.exec(info)?.[1]);
  const size = /^Page size:\s+([\d.]+) x ([\d.]+)/m.exec(info);
  const turned = Number(/^Page rot:\s+(\d+)/m.exec(info)?.[1] ?? 0) % 180 !== 0;
  const wide = Number(size?.[1]) > Number(size?.[2]);
  return { pages, landscape: wide !== turned };
}

const UNREADABLE: Record<PrintableKind, string> = {
  pdf: "We couldn’t open this PDF. If it asks for a password, save a copy without one and try again.",
  image: "We couldn’t open this picture. It may be damaged.",
  office:
    "We couldn’t open this document. Saving it as a PDF first usually helps.",
};

/** Turns anything we accept into the PDF that gets previewed and printed. */
export async function toPdf(
  name: string,
  bytes: Uint8Array,
): Promise<ConvertedDocument> {
  const kind = printableKind(name);
  if (!kind) {
    throw new DocumentError(
      "We can print PDFs, pictures and Office documents. This file is something else.",
    );
  }
  return converting(() =>
    withWorkspace(async (home) => {
      const input = join(home, `input.${extensionOf(name)}`);
      await writeFile(input, bytes);
      let path = input;
      let described: Omit<ConvertedDocument, "pdf">;
      try {
        if (kind === "office") path = await officeToPdf(home, input);
        if (kind === "image") path = await imageToPdf(home, input);
        described = await describe(home, path);
      } catch (error) {
        console.error(`[print] could not convert a ${kind}`, error);
        throw new DocumentError(UNREADABLE[kind]);
      }
      if (!described.pages) throw new DocumentError(UNREADABLE[kind]);
      if (described.pages > MAX_PAGES) {
        throw new DocumentError(
          `This has ${described.pages.toLocaleString("en")} pages. We can print up to ${MAX_PAGES} at a time.`,
        );
      }
      return { ...described, pdf: await readFile(path) };
    }),
  );
}

export function previewPage(pdf: Buffer, page: number): Promise<Buffer> {
  return converting(() =>
    withWorkspace(async (home) => {
      await writeFile(join(home, "in.pdf"), pdf);
      const at = String(page);
      await run(
        "pdftoppm",
        [
          "-png",
          "-singlefile",
          "-scale-to",
          "1100",
          "-f",
          at,
          "-l",
          at,
          "in.pdf",
          "page",
        ],
        { home, timeoutMs: 30_000 },
      );
      return readFile(join(home, "page.png"));
    }),
  );
}
