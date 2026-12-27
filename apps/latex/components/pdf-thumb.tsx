"use client";

import { useEffect, useRef, useState } from "react";

import { openPdf } from "@/lib/pdf";

/** The first page of a PDF, as wide as where it is put. */
export function PdfThumb({ url }: { url: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  useEffect(() => {
    let live = true;
    setState("loading");
    const opening = openPdf(url);
    opening
      .then(async (pdf) => {
        const page = await pdf.getPage(1);
        const element = canvas.current;
        if (!live || !element) return;
        const { width } = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({
          scale: (element.clientWidth * devicePixelRatio) / width,
        });
        element.width = viewport.width;
        element.height = viewport.height;
        await page.render({ canvas: element, viewport }).promise;
        if (live) setState("ready");
      })
      .catch(() => live && setState("failed"));
    return () => {
      live = false;
      opening.then((pdf) => pdf.loadingTask.destroy()).catch(() => undefined);
    };
  }, [url]);
  return state === "failed" ? (
    <p className="note">No preview</p>
  ) : (
    <canvas ref={canvas} className="pdf-thumb" data-state={state} />
  );
}
