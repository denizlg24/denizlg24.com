import type { AltHandlers, AltWarmer } from "../handler-types";
import {
  europeFundSnapshot,
  europeSnapshot,
  universeSnapshot,
  warmEurope,
  warmEuropeFunds,
  warmUniverse,
} from "../universe/build";

export const handlers: AltHandlers = {
  "universe.stocks": () => universeSnapshot(),
  "universe.europe": () => europeSnapshot(),
  "universe.funds": () => europeFundSnapshot(),
};

export const warmers: AltWarmer[] = [
  { name: "universe", everyMs: 10 * 60_000, run: warmUniverse },
  { name: "universe-europe", everyMs: 10 * 60_000, run: warmEurope },
  { name: "funds-europe", everyMs: 30 * 60_000, run: warmEuropeFunds },
];
