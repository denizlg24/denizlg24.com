/** What print.denizlg24.com accepts; the drive offers "Print" for the same files. */
export type PrintableKind = "pdf" | "image" | "office";

const KINDS: Record<PrintableKind, readonly string[]> = {
  pdf: ["pdf"],
  image: [
    "jpg",
    "jpeg",
    "png",
    "webp",
    "gif",
    "heic",
    "heif",
    "avif",
    "bmp",
    "tif",
    "tiff",
  ],
  office: [
    "doc",
    "docx",
    "odt",
    "rtf",
    "txt",
    "xls",
    "xlsx",
    "ods",
    "csv",
    "ppt",
    "pptx",
    "odp",
  ],
};

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function printableKind(name: string): PrintableKind | null {
  const extension = extensionOf(name);
  if (KINDS.pdf.includes(extension)) return "pdf";
  if (KINDS.image.includes(extension)) return "image";
  if (KINDS.office.includes(extension)) return "office";
  return null;
}

/** For the file input's `accept`. */
export const ACCEPTED = Object.values(KINDS)
  .flat()
  .map((extension) => `.${extension}`)
  .join(",");
