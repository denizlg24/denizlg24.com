"use client";

import { useEffect, useRef } from "react";

const TOKENS = 17_000;
const PAUSE = 3_500;

/** Writes 17,000 tokens in one second, again and again while it is on screen. */
export function OneSecond() {
  const ref = useRef<HTMLCanvasElement>(null);
  const count = useRef<HTMLOutputElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let text = "";
    let full: HTMLCanvasElement | undefined;
    let rows = 1;
    let frame = 0;
    let began = 0;
    let visible = false;

    const set = () => {
      const scale = Math.min(devicePixelRatio, 2);
      const width = Math.round(canvas.clientWidth * scale);
      const height = Math.round(canvas.clientHeight * scale);
      if (!text || !width || !height) return;
      canvas.width = width;
      canvas.height = height;
      full = document.createElement("canvas");
      full.width = width;
      full.height = height;
      const page = full.getContext("2d");
      if (!page) return;
      const style = getComputedStyle(canvas);
      const words = text.split(" ");
      const lines = (size: number, print: boolean) => {
        page.font = `400 ${size}px ${style.fontFamily}`;
        const leading = size * 1.3;
        const gap = page.measureText(" ").width;
        let line = "";
        let used = 0;
        let row = 0;
        for (const word of words) {
          const wide = page.measureText(word).width;
          if (used + wide > width) {
            if (print) page.fillText(line, 0, (row + 0.8) * leading);
            row++;
            line = "";
            used = 0;
          }
          line += `${word} `;
          used += wide + gap;
        }
        if (print) page.fillText(line, 0, (row + 0.8) * leading);
        return row + 1;
      };
      let low = 2;
      let high = 40;
      for (let n = 0; n < 11; n++) {
        const size = (low + high) / 2;
        if (lines(size, false) * size * 1.3 <= height) low = size;
        else high = size;
      }
      page.fillStyle = style.color;
      rows = lines(low, true);
      canvas.dataset.rows = String(rows);
      canvas.style.setProperty("--leading", `${low * 1.3}`);
      draw(still ? 1 : 0, low * 1.3);
      leading = low * 1.3;
    };
    let leading = 1;
    const draw = (part: number, tall: number) => {
      if (!full) return;
      const at = part * rows;
      const row = Math.floor(at);
      context.clearRect(0, 0, canvas.width, canvas.height);
      if (row > 0)
        context.drawImage(
          full,
          0,
          0,
          canvas.width,
          Math.min(canvas.height, row * tall),
          0,
          0,
          canvas.width,
          Math.min(canvas.height, row * tall),
        );
      const wide = (at - row) * canvas.width;
      if (wide > 1 && row * tall < canvas.height)
        context.drawImage(
          full,
          0,
          row * tall,
          wide,
          tall,
          0,
          row * tall,
          wide,
          tall,
        );
      if (count.current)
        count.current.textContent = Math.round(part * TOKENS).toLocaleString(
          "en-US",
        );
    };
    const step = (now: number) => {
      began ||= now;
      const elapsed = (now - began) / 1000;
      draw(Math.min(1, elapsed), leading);
      if (now - began > 1000 + PAUSE) began = now;
      frame = visible ? requestAnimationFrame(step) : 0;
    };
    const sizes = new ResizeObserver(set);
    const sight = new IntersectionObserver(
      ([entry]) => {
        visible = entry?.isIntersecting ?? false;
        if (visible && !frame && !still) {
          began = 0;
          frame = requestAnimationFrame(step);
        }
      },
      { threshold: 0.35 },
    );
    const gone = new AbortController();
    fetch("/second.txt", { signal: gone.signal })
      .then((response) => {
        if (!response.ok) throw new Error(`Text answered ${response.status}`);
        return response.text();
      })
      .then(async (body) => {
        await document.fonts.ready;
        text = body;
        sizes.observe(canvas);
        sight.observe(canvas);
      })
      .catch(() => {
        if (!gone.signal.aborted && canvas.parentElement)
          canvas.parentElement.dataset.failed = "true";
      });
    return () => {
      gone.abort();
      cancelAnimationFrame(frame);
      sizes.disconnect();
      sight.disconnect();
    };
  }, []);
  return (
    <div className="page">
      <canvas
        ref={ref}
        role="img"
        aria-label="17,000 tokens of text appearing within one second"
      />
      <p>
        <output ref={count}>17,000</output> tokens
      </p>
    </div>
  );
}
