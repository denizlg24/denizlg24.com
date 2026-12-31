"use client";

import { useCallback } from "react";
import { SceneCanvas } from "@/components/canvas";
import type { Chip } from "@/lib/scene/chips";

export function ChipView({ name, label }: { name: Chip; label: string }) {
  const start = useCallback(
    async (canvas: HTMLCanvasElement) => {
      const [{ mount }, { chip }] = await Promise.all([
        import("@/lib/scene/stage"),
        import("@/lib/scene/chips"),
      ]);
      const font = getComputedStyle(document.body).fontFamily;
      await document.fonts.load(`500 40px ${font}`);
      return mount(canvas, (stage) => chip(stage, name, font));
    },
    [name],
  );
  return <SceneCanvas start={start} className="chip" label={label} />;
}
