import Image from "next/image";
import { LookGate } from "@/components/look/look-controls";
import { PixelForest } from "./pixel-forest";

const pixelText =
  "[text-shadow:-2px_0_0_#0b1612,2px_0_0_#0b1612,0_-2px_0_#0b1612,0_2px_0_#0b1612,3px_3px_0_#0b1612,5px_5px_0_rgba(11,22,18,0.55)]";

export function PixelHero() {
  return (
    <section className="relative isolate h-[min(100svh,56rem)] min-h-[34rem] w-full overflow-hidden bg-[#131c16]">
      <LookGate look="pixel">
        <PixelForest />
      </LookGate>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-48 bg-[linear-gradient(to_bottom,transparent,color-mix(in_oklab,var(--background)_70%,transparent)_55%,var(--background))]" />
      <div className="relative z-10 flex h-full flex-col items-center justify-center gap-4 px-4 pt-20 text-center font-pixel text-[#f1e6c2]">
        <h1 className={`text-5xl sm:text-7xl md:text-8xl ${pixelText}`}>
          Deniz Güneş
        </h1>
        <p className={`max-w-2xl text-sm sm:text-lg ${pixelText}`}>
          AI Engineer @ Pandora • Hardware/Software Co-Design • MSc @ DTU
        </p>
        <p className={`text-sm sm:text-base ${pixelText}`}>
          from Porto to Copenhagen
        </p>
        <div className="flex items-center gap-4" aria-hidden>
          <Image
            src="/portugal-flag.svg"
            alt=""
            width={48}
            height={32}
            className="h-6 w-auto [image-rendering:pixelated]"
          />
          <svg viewBox="0 0 37 28" className="h-6 w-auto" role="img">
            <rect width="37" height="28" fill="#c8102e" />
            <rect x="12" width="4" height="28" fill="#fff" />
            <rect y="12" width="37" height="4" fill="#fff" />
          </svg>
        </div>
        <code className="mt-2 inline-flex items-center gap-2 border-2 border-[#f1e6c2]/70 bg-[#0b1612]/70 px-3 py-1.5 font-pixel text-sm text-[#f1e6c2]">
          <span className="text-[#e5c07b]">$</span>ssh me.denizlg24.com
          <span className="inline-block h-4 w-2 bg-[#e5c07b] animate-caret-blink" />
        </code>
      </div>
    </section>
  );
}
