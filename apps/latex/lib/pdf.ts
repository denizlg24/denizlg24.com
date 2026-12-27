import type { PDFDocumentProxy } from "pdfjs-dist";

let library: Promise<typeof import("pdfjs-dist")> | null = null;

function pdfjs() {
  library ??= import("pdfjs-dist").then((module) => {
    module.GlobalWorkerOptions.workerPort = new Worker(
      new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url),
      { type: "module" },
    );
    return module;
  });
  return library;
}

export async function openPdf(url: string): Promise<PDFDocumentProxy> {
  const { getDocument } = await pdfjs();
  return getDocument({ url }).promise;
}

export async function textLayer(
  options: ConstructorParameters<typeof import("pdfjs-dist").TextLayer>[0],
) {
  const { TextLayer } = await pdfjs();
  return new TextLayer(options);
}
