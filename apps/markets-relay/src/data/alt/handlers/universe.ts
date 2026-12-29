import type { AltHandlers, AltWarmer } from "../handler-types";
import {
  europeFundSnapshot,
  europeSnapshot,
  universeSnapshot,
  usFundSnapshot,
  warmEurope,
  warmEuropeFundHistory,
  warmEuropeFunds,
  warmFundGroups,
  warmUniverse,
  warmUsFundHistory,
  warmUsFunds,
} from "../universe/build";

export const handlers: AltHandlers = {
  "universe.stocks": () => universeSnapshot(),
  "universe.europe": () => europeSnapshot(),
  "universe.funds": () => europeFundSnapshot(),
  "universe.funds.us": () => usFundSnapshot(),
};

export const warmers: AltWarmer[] = [
  { name: "universe", everyMs: 10 * 60_000, run: warmUniverse },
  { name: "universe-europe", everyMs: 10 * 60_000, run: warmEurope },
  { name: "funds-europe", everyMs: 30 * 60_000, run: warmEuropeFunds },
  { name: "funds-us", everyMs: 30 * 60_000, run: warmUsFunds },
  {
    name: "fund-history-us",
    everyMs: 60 * 60_000,
    run: warmUsFundHistory,
  },
  {
    name: "fund-history-europe",
    everyMs: 60 * 60_000,
    run: warmEuropeFundHistory,
  },
  { name: "fund-groups", everyMs: 60 * 60_000, run: warmFundGroups },
];
