"use client";

import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { DieStop } from "@/lib/die/engine";
import type { PlacedBlock } from "@/lib/die/layout";

export function DieStage({
  blocks,
  stops,
  poster = false,
  children,
}: {
  blocks: PlacedBlock[];
  stops: DieStop[];
  /** The first stop is the home pose, which has a prerendered image. */
  poster?: boolean;
  /** One caption per stop. */
  children: ReactNode;
}) {
  const router = useRouter();
  const track = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const traces = useRef<SVGSVGElement>(null);
  const label = useRef<HTMLParagraphElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let unmount: (() => void) | undefined;
    let cancelled = false;
    import("@/lib/die/engine").then(({ mountDie }) => {
      if (
        cancelled ||
        !track.current ||
        !canvas.current ||
        !traces.current ||
        !label.current
      ) {
        return;
      }
      unmount = mountDie(
        {
          track: track.current,
          canvas: canvas.current,
          traces: traces.current,
          label: label.current,
        },
        blocks,
        stops,
        {
          onReady: () => setReady(true),
          onOpen: (id) => router.push(`/projects/${id}`),
        },
      );
    });
    return () => {
      cancelled = true;
      unmount?.();
    };
  }, [blocks, stops, router]);

  return (
    <div
      className="stage"
      ref={track}
      data-ready={ready || undefined}
      data-solo={stops.length === 1 || undefined}
    >
      <div className="rail">
        <div className="die">
          {poster ? (
            <picture>
              <source
                media="(max-aspect-ratio: 4/5)"
                srcSet="/die/poster-portrait.webp"
              />
              <img
                className="poster"
                src="/die/poster.webp"
                alt="A silicon die in iridescent colours. Each block is one app or package from Deniz’s monorepo, sized by its lines of code."
                fetchPriority="high"
              />
            </picture>
          ) : null}
          <canvas ref={canvas} />
          <svg ref={traces} className="traces" aria-hidden="true" />
          <p ref={label} className="block-label" hidden aria-hidden="true" />
        </div>
      </div>
      {children}
    </div>
  );
}
