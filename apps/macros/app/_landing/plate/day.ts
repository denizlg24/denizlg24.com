import {
  type DemoEntry,
  demoClock,
  demoTargets,
  laterEntries,
  sumMacros,
  todaysEntries,
} from "@/app/_landing/demo-data";

export type DishId = "oats" | "flat-white" | "chicken-rice" | "snack" | "poke";

export interface Dish {
  id: DishId;
  /** `HH:mm`, when it was eaten. */
  time: string;
  hour: number;
  entries: ReadonlyArray<DemoEntry>;
}

export interface PlateState {
  /** Wall-clock time under the knife, `HH:mm`. */
  clock: string;
  /** How far each dish has landed, 0 (not eaten yet) to 1 (on the plate). */
  landed: Record<DishId, number>;
  caloriesLeft: number;
  /** Eaten share of each macro target, 0 to 1. */
  progress: { protein: number; carbs: number; fat: number };
}

export function hourOf(time: string) {
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  return hours + minutes / 60;
}

function dish(
  id: DishId,
  source: ReadonlyArray<DemoEntry>,
  ids: string[],
): Dish {
  const entries = source.filter((entry) => ids.includes(entry.id));
  const time = entries[0]?.time ?? demoClock;
  return { id, time, hour: hourOf(time), entries };
}

export const dishes: ReadonlyArray<Dish> = [
  dish("oats", todaysEntries, ["oats"]),
  dish("flat-white", todaysEntries, ["flat-white"]),
  dish("chicken-rice", todaysEntries, ["chicken-rice"]),
  dish("snack", laterEntries, ["greek-yogurt", "blueberries"]),
  dish("poke", laterEntries, ["poke"]),
];

/** The hour the page opens on: the same moment every phone on it shows. */
export const openingHour = hourOf(demoClock);

/** Scroll share against hours since midnight: the night passes faster. */
const PACE: ReadonlyArray<readonly [progress: number, hour: number]> = [
  [0, openingHour],
  [0.04, openingHour],
  [0.44, 22],
  [0.54, 24 + 7],
  [0.94, 24 + openingHour],
  [1, 24 + openingHour],
];

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** One full turn of the plate, from the opening hour to the same time next day. */
export function hourAt(progress: number) {
  const at = clamp(progress);
  for (let index = 1; index < PACE.length; index += 1) {
    const from = PACE[index - 1];
    const to = PACE[index];
    if (!from || !to || at > to[0]) continue;
    const share = (at - from[0]) / (to[0] - from[0]);
    return from[1] + (to[1] - from[1]) * share;
  }
  return 24 + openingHour;
}

/** Degrees clockwise from the top, where noon is. */
export function hourAngle(hour: number) {
  return (hour - 12) * 15;
}

const LANDING_HOURS = 0.5;
const CLEARING_HOURS = 0.75;

/** A dish finishes landing at the minute it was eaten; midnight clears the plate. */
function landedAt(hour: number, eatenAt: number) {
  const landing = 1 - clamp((eatenAt - hour) / LANDING_HOURS);
  const clearing = clamp((24 - hour) / CLEARING_HOURS);
  return Math.min(landing, clearing);
}

function clockAt(hour: number) {
  const minutes = Math.round(hour * 60) % (24 * 60);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/** What is on the plate at an hour; 24 and up is the following day. */
export function plateAt(hour: number): PlateState {
  const timeOfDay = hour % 24;
  const landed: Record<DishId, number> = {
    oats: 0,
    "flat-white": 0,
    "chicken-rice": 0,
    snack: 0,
    poke: 0,
  };
  const eaten = { calories: 0, protein: 0, carbs: 0, fat: 0 };
  for (const item of dishes) {
    const share = landedAt(timeOfDay, item.hour);
    const totals = sumMacros(item.entries);
    landed[item.id] = share;
    eaten.calories += totals.calories * share;
    eaten.protein += totals.protein * share;
    eaten.carbs += totals.carbs * share;
    eaten.fat += totals.fat * share;
  }
  return {
    clock: clockAt(hour),
    landed,
    caloriesLeft: Math.round(demoTargets.calories - eaten.calories),
    progress: {
      protein: clamp(eaten.protein / demoTargets.protein),
      carbs: clamp(eaten.carbs / demoTargets.carbs),
      fat: clamp(eaten.fat / demoTargets.fat),
    },
  };
}
