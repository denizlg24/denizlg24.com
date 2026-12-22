import type { AltHandlers, AltWarmer } from "../handler-types";
import { universeSnapshot, warmUniverse } from "../universe/build";

export const handlers: AltHandlers = {
  "universe.stocks": () => universeSnapshot(),
};

export const warmers: AltWarmer[] = [
  { name: "universe", everyMs: 10 * 60_000, run: warmUniverse },
];
