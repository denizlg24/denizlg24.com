import { cn } from "@repo/ui/utils";
import { Check } from "lucide-react";
import { TurningPlate } from "@/app/_landing/plate/turning-plate";
import { container, GetTheApp } from "@/app/_landing/site";

const HIGHLIGHTS = [
  "Free, with no ads",
  "Scan barcodes and labels",
  "Targets that adapt every week",
] as const;

export function Hero() {
  return (
    <section
      aria-labelledby="hero-title"
      className={cn(container, "max-w-[96rem] lg:flex lg:gap-8 xl:gap-14")}
    >
      <div className="hero-copy">
        <p className="eyebrow">Nutrition tracking for iPhone and Android</p>
        <h1 id="hero-title" className="hero-title">
          <span className="block">Know what you eat.</span>{" "}
          <span className="block">Learn what you burn.</span>
        </h1>
        <p className="mt-6 max-w-[33rem] text-lg leading-[1.45] font-medium text-pretty xl:text-xl xl:leading-[1.45]">
          Macros logs what you eat in a few taps, draws a weight trend through
          the day-to-day noise, and works out what you actually burn from your
          own logs and weigh-ins — then sets next week’s targets from it.
        </p>
        <GetTheApp className="mt-8" />
        <ul className="mt-7 flex flex-wrap gap-x-5 gap-y-2 text-base font-semibold">
          {HIGHLIGHTS.map((highlight) => (
            <li key={highlight} className="flex items-center gap-1.5">
              <Check aria-hidden="true" className="size-4" strokeWidth={3} />
              {highlight}
            </li>
          ))}
        </ul>
      </div>
      <TurningPlate />
    </section>
  );
}
