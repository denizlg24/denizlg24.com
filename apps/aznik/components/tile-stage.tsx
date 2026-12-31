"use client";

import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import { SceneCanvas } from "@/components/canvas";
import { LOADED } from "@/lib/facts";

export function TileStage() {
  const section = useRef<HTMLElement>(null);
  const [side, setSide] = useState<0 | 1>(0);

  const start = useCallback(async (canvas: HTMLCanvasElement) => {
    const [{ mount }, { tiles }] = await Promise.all([
      import("@/lib/scene/stage"),
      import("@/lib/scene/tiles"),
    ]);
    return mount(canvas, (stage) =>
      tiles(stage, {
        progress: () => {
          const box = section.current?.getBoundingClientRect();
          if (!box) return 0;
          return Math.min(
            1,
            Math.max(0, -box.top / Math.max(1, box.height - innerHeight)),
          );
        },
        onLoad: setSide,
      }),
    );
  }, []);

  const loaded = LOADED[side];
  return (
    <section className="opening" ref={section}>
      <SceneCanvas
        start={start}
        className="tiles"
        label="A chip covered in hand-painted Portuguese tiles. The tiles turn over and show another picture."
      />
      <div className="first">
        <h1>
          Ultra-low-latency inference on rewritable silicon
          <span className="stop">.</span>
        </h1>
        <p>
          Aznik is an AI accelerator with the whole language model in on-chip
          memory. Load new weights and the same chip runs a different model.
        </p>
        <Link className="action" href="/products">
          See the chips
        </Link>
      </div>
      <dl className="loaded" aria-live="off">
        <dt>Loaded</dt>
        <dd key={side}>
          {loaded.model}
          <span>{loaded.kind}</span>
        </dd>
      </dl>
      <div className="second">
        <p className="figure">17,000</p>
        <p>
          tokens per second for a single user.
          <br />
          RW1 design target, Llama 3.1 8B.
        </p>
      </div>
      <ul className="aside">
        <li>
          <b>59 µs</b> per token, end to end
        </li>
        <li>
          <b>8,192</b> tokens of context
        </li>
        <li>
          <b>0 bytes</b> of weights from external DRAM
        </li>
      </ul>
    </section>
  );
}
