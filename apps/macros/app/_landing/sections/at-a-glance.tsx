import { cn } from "@repo/ui/utils";
import {
  demoTargets,
  formatNumber,
  todaysTotals,
} from "@/app/_landing/demo-data";
import { HeroPhone, type HeroScreen } from "@/app/_landing/hero-phone";
import { LogScreen } from "@/app/_landing/screens/log-screen";
import { ProgressScreen } from "@/app/_landing/screens/progress-screen";
import { TodayScreen } from "@/app/_landing/screens/today-screen";
import { container } from "@/app/_landing/site";

const SCREENS = [
  {
    tab: "today",
    label: "Today",
    description: `The Macros Today screen: ${formatNumber(demoTargets.calories - todaysTotals.calories)} kcal left of ${formatNumber(demoTargets.calories)}, protein, carbs and fat meters, habits and the seven-day energy balance.`,
    content: <TodayScreen />,
  },
  {
    tab: "log",
    label: "Log",
    description:
      "The Macros food log: a week of calorie rings, the day’s totals, and the day hour by hour, with each food’s calories and macros.",
    content: <LogScreen />,
  },
  {
    tab: "progress",
    label: "Progress",
    description:
      "The Macros Progress screen: a three-month weight trend with scale readings, a goal line, and the expenditure estimate.",
    content: <ProgressScreen />,
  },
] satisfies HeroScreen[];

const FIGURES = [
  {
    value: "24",
    unit: "hours",
    text: "in a log that runs by the clock. Food lands at the time you ate it, never in a meal slot.",
  },
  {
    value: "50+",
    unit: "nutrients",
    text: "from fiber to vitamin D, measured against daily reference intakes.",
  },
  {
    value: "7",
    unit: "days",
    text: "between check-ins, on the weekday you choose. Targets move only when you do.",
  },
  {
    value: "0",
    unit: "ads",
    text: "and no trackers or third-party analytics. What you eat stays your business.",
  },
] as const;

export function AtAGlance() {
  return (
    <section aria-label="Macros at a glance" className="py-10 sm:py-16">
      <div
        className={cn(
          container,
          "grid items-center gap-16 lg:grid-cols-[minmax(0,1fr)_auto] lg:gap-24",
        )}
      >
        <ul className="grid gap-x-10 gap-y-12 sm:grid-cols-2 sm:gap-y-16">
          {FIGURES.map((figure) => (
            <li key={figure.unit} className="reveal">
              <p className="flex items-baseline gap-x-2.5">
                <span className="font-figure text-[5rem] leading-[0.8] font-extrabold tracking-[-0.04em] text-accent-ink sm:text-[6.5rem]">
                  {figure.value}
                </span>
                <span className="text-xl font-bold">{figure.unit}</span>
              </p>
              <p className="mt-5 max-w-[19rem] text-[17px] leading-normal text-muted-foreground text-pretty">
                {figure.text}
              </p>
            </li>
          ))}
        </ul>
        <div className="flex justify-center">
          <HeroPhone screens={SCREENS} />
        </div>
      </div>
    </section>
  );
}
