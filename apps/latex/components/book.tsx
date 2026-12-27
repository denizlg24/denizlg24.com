"use client";

import { type CSSProperties, useEffect, useRef } from "react";

import { type Book, bookFor, type TemplateId } from "@/lib/templates";
import { drawFigure } from "./figures";

type Vars = CSSProperties & Record<`--${string}`, string | number>;

export function clothVars(id: TemplateId): Vars {
  const book = bookFor(id);
  return {
    "--cloth": book.cloth,
    "--ink": book.ink,
    "--ground": book.ground,
    "--ground-ink": book.groundInk,
    "--face": `"${book.font}"`,
    "--weight": book.weight,
    "--scale": book.scale,
  };
}

/** The largest size at which the name still fits its cover. */
function fitTitle(title: HTMLElement, cover: HTMLElement): void {
  const PROBE = 100;
  title.style.fontSize = `${PROBE}px`;
  title.style.width = "max-content";
  const wide = title.offsetWidth;
  title.style.width = "";
  title.style.fontSize = `${Math.min(
    (PROBE * cover.clientWidth * 0.8) / wide,
    cover.clientHeight * 0.17,
  )}px`;
}

export function Cover({ book, className }: { book: Book; className?: string }) {
  const cover = useRef<HTMLSpanElement>(null);
  const title = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let live = true;
    const paint = () => {
      if (!live || !cover.current || !title.current || !canvas.current) return;
      fitTitle(title.current, cover.current);
      void drawFigure(canvas.current, book.id, book.art);
    };
    void document.fonts
      .load(`${book.weight} 40px "${book.font}"`)
      .then(paint, paint);
    const sizes = new ResizeObserver(paint);
    if (cover.current) sizes.observe(cover.current);
    return () => {
      live = false;
      sizes.disconnect();
    };
  }, [book]);

  return (
    <span
      ref={cover}
      className={`cover ${className ?? ""}`}
      style={clothVars(book.id)}
    >
      <span className="cover-title">
        <span ref={title}>
          {book.name.split(" ").map((word) => (
            <span key={word}>{word}</span>
          ))}
        </span>
      </span>
      <canvas ref={canvas} />
    </span>
  );
}
