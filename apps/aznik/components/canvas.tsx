"use client";

import { useEffect, useRef } from "react";

/** A canvas that starts its scene once it comes near the screen. */
export function SceneCanvas({
  start,
  className,
  label,
}: {
  start: (canvas: HTMLCanvasElement) => Promise<() => void>;
  className?: string;
  label: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let ended = false;
    let end: (() => void) | undefined;
    const sight = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        sight.disconnect();
        start(canvas).then(
          (stop) => {
            if (ended) stop();
            else end = stop;
          },
          () => {
            canvas.dataset.failed = "true";
          },
        );
      },
      { rootMargin: "50% 0px" },
    );
    sight.observe(canvas);
    return () => {
      ended = true;
      sight.disconnect();
      end?.();
    };
  }, [start]);
  return (
    <canvas ref={ref} className={className} role="img" aria-label={label} />
  );
}
