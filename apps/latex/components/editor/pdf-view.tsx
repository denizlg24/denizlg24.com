"use client";

import type { PDFDocumentProxy } from "pdfjs-dist";
import {
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";

import { MinusIcon, PlusIcon } from "@/components/icons";
import { openPdf, textLayer } from "@/lib/pdf";
import type { PagePlace } from "@/lib/synctex";

export interface PdfHandle {
  show: (place: PagePlace) => void;
}

interface Opened {
  pdf: PDFDocumentProxy;
  url: string;
  sizes: { width: number; height: number }[];
}

const STEPS = [0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 3];
const GAP = 14;

export function PdfView({
  ref,
  url,
  onPick,
}: {
  ref: Ref<PdfHandle>;
  url: string;
  onPick: (page: number, x: number, y: number) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [problem, setProblem] = useState(false);
  const [width, setWidth] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [page, setPage] = useState(1);
  const [flash, setFlash] = useState<(PagePlace & { key: number }) | null>(
    null,
  );

  // The pages already up stay up until their replacements are ready.
  useEffect(() => {
    let live = true;
    const opening = openPdf(url);
    opening
      .then(async (pdf) => {
        const sizes = await Promise.all(
          Array.from({ length: pdf.numPages }, async (_, index) => {
            const { width, height } = (
              await pdf.getPage(index + 1)
            ).getViewport({ scale: 1 });
            return { width, height };
          }),
        );
        if (!live) return;
        setProblem(false);
        setOpened({ pdf, url, sizes });
      })
      .catch(() => live && setProblem(true));
    return () => {
      live = false;
    };
  }, [url]);
  useEffect(
    () => () => {
      void opened?.pdf.loadingTask.destroy();
    },
    [opened],
  );

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sizes = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => setWidth(element.clientWidth), 80);
    });
    sizes.observe(element);
    setWidth(element.clientWidth);
    return () => {
      clearTimeout(timer);
      sizes.disconnect();
    };
  }, []);

  const widest = Math.max(
    1,
    ...(opened?.sizes.map((size) => size.width) ?? []),
  );
  const scale = (Math.max(120, width - 2 * GAP) / widest) * zoom;

  const top = useCallback(
    (index: number) =>
      (opened?.sizes ?? [])
        .slice(0, index)
        .reduce((sum, size) => sum + size.height * scale + GAP, GAP),
    [opened, scale],
  );

  // Zooming keeps the same words in the middle of the window.
  const before = useRef(scale);
  useEffect(() => {
    const element = scroller.current;
    if (element && before.current !== scale) {
      const middle = element.scrollTop + element.clientHeight / 2;
      element.scrollTop =
        middle * (scale / before.current) - element.clientHeight / 2;
    }
    before.current = scale;
  }, [scale]);

  useImperativeHandle(ref, () => ({
    show(place) {
      const element = scroller.current;
      if (!element) return;
      element.scrollTo({
        top: top(place.page - 1) + place.y * scale - element.clientHeight / 3,
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth",
      });
      setFlash({ ...place, key: Date.now() });
    },
  }));

  const step = (direction: 1 | -1) => {
    const next =
      direction === 1
        ? STEPS.find((entry) => entry > zoom + 0.01)
        : STEPS.findLast((entry) => entry < zoom - 0.01);
    if (next) setZoom(next);
  };

  return (
    <div className="pdf">
      <section
        className="pdf-scroll"
        ref={scroller}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: scrolled with the keyboard
        tabIndex={0}
        aria-label="Typeset pages"
        onScroll={(event) => {
          const middle =
            event.currentTarget.scrollTop +
            event.currentTarget.clientHeight / 2;
          const count = opened?.sizes.length ?? 1;
          let at = 1;
          while (at < count && top(at) < middle) at += 1;
          setPage(at);
        }}
      >
        {opened?.sizes.map((size, index) => (
          <Page
            key={index}
            pdf={opened.pdf}
            index={index}
            width={size.width * scale}
            height={size.height * scale}
            scale={scale}
            onPick={onPick}
          >
            {flash?.page === index + 1 && (
              <span
                key={flash.key}
                className="flash"
                style={{
                  left: flash.x * scale - 4,
                  top: flash.y * scale - 3,
                  width: flash.width * scale + 8,
                  height: flash.height * scale + 6,
                }}
              />
            )}
          </Page>
        ))}
        {problem && <p className="pdf-note">The PDF did not load.</p>}
      </section>
      {opened && (
        <div className="pdf-tools">
          <span aria-live="off">
            {Math.min(page, opened.sizes.length)} / {opened.sizes.length}
          </span>
          <button
            type="button"
            className="icon-button"
            aria-label="Smaller"
            onClick={() => step(-1)}
          >
            <MinusIcon />
          </button>
          <button
            type="button"
            className="quiet-button"
            title="Fit the width"
            onClick={() => setZoom(1)}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Larger"
            onClick={() => step(1)}
          >
            <PlusIcon />
          </button>
        </div>
      )}
    </div>
  );
}

function Page({
  pdf,
  index,
  width,
  height,
  scale,
  onPick,
  children,
}: {
  pdf: PDFDocumentProxy;
  index: number;
  width: number;
  height: number;
  scale: number;
  onPick: (page: number, x: number, y: number) => void;
  children: React.ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);

  useEffect(() => {
    if (!box.current) return;
    const seen = new IntersectionObserver(
      ([entry]) => setNear(entry?.isIntersecting ?? false),
      { rootMargin: "900px" },
    );
    seen.observe(box.current);
    return () => seen.disconnect();
  }, []);

  useEffect(() => {
    const holder = surface.current;
    if (!near || !holder) {
      holder?.replaceChildren();
      return;
    }
    let live = true;
    let stop: (() => void) | undefined;
    const draw = async () => {
      const page = await pdf.getPage(index + 1);
      if (!live) return;
      const density = Math.min(3, Math.max(1, devicePixelRatio));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width * density);
      canvas.height = Math.floor(viewport.height * density);
      const task = page.render({
        canvas,
        viewport: page.getViewport({ scale: scale * density }),
      });
      stop = () => task.cancel();
      await task.promise;
      const words = document.createElement("div");
      words.className = "textLayer";
      words.style.setProperty("--total-scale-factor", String(scale));
      const layer = await textLayer({
        textContentSource: await page.getTextContent(),
        container: words,
        viewport,
      });
      await layer.render();
      // Drawn aside and swapped in whole, so a new build never flickers.
      if (live) holder.replaceChildren(canvas, words);
    };
    draw().catch(() => undefined);
    return () => {
      live = false;
      stop?.();
    };
  }, [near, pdf, index, scale]);

  return (
    <div
      ref={box}
      className="pdf-page"
      style={{ width, height }}
      onDoubleClick={(event) => {
        const bounds = event.currentTarget.getBoundingClientRect();
        getSelection()?.removeAllRanges();
        onPick(
          index + 1,
          (event.clientX - bounds.left) / scale,
          (event.clientY - bounds.top) / scale,
        );
      }}
    >
      <div ref={surface} />
      {children}
    </div>
  );
}
