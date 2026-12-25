"use client";

import { useEffect, useRef } from "react";
import { randomSheet, sheetPixels } from "@/lib/visual-cryptography";

const COLUMNS = 480;
const ROWS = 6;
const DOT = 4;

/** A sliver of the hero's file sheet, wide enough for any screen. */
export function NoiseStrip() {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const sheet = randomSheet(COLUMNS * ROWS, (bytes) => {
      crypto.getRandomValues(bytes);
    });
    canvas.current
      ?.getContext("2d")
      ?.putImageData(
        new ImageData(
          sheetPixels(sheet, COLUMNS, [43, 71, 255], [255, 255, 255]),
          COLUMNS * 2,
          ROWS * 2,
        ),
        0,
        0,
      );
  }, []);

  return (
    <div aria-hidden="true" className="h-12 overflow-hidden">
      <canvas
        ref={canvas}
        width={COLUMNS * 2}
        height={ROWS * 2}
        className="max-w-none [image-rendering:pixelated]"
        style={{ width: COLUMNS * 2 * DOT, height: ROWS * 2 * DOT }}
      />
    </div>
  );
}
