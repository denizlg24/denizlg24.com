import type { AltHandlers, AltWarmer } from "./handler-types";
import * as archive from "./handlers/archive";
import * as calendar from "./handlers/calendar";
import * as congress from "./handlers/congress";
import * as edgar from "./handlers/edgar";
import * as etfFlows from "./handlers/etf-flows";
import * as fundamentals from "./handlers/fundamentals";
import * as gov from "./handlers/gov";
import * as ibkr from "./handlers/ibkr";
import * as macro from "./handlers/macro";
import * as market from "./handlers/market";
import * as markets from "./handlers/markets";
import * as news from "./handlers/news";
import * as options from "./handlers/options";
import * as rates from "./handlers/rates";
import * as ratings from "./handlers/ratings";
import * as sec from "./handlers/sec";
import * as shorts from "./handlers/shorts";
import * as social from "./handlers/social";
import * as universe from "./handlers/universe";
import * as yahoo from "./handlers/yahoo";

const domains: { handlers: AltHandlers; warmers: AltWarmer[] }[] = [
  congress,
  gov,
  sec,
  market,
  archive,
  shorts,
  rates,
  yahoo,
  markets,
  edgar,
  news,
  universe,
  ratings,
  etfFlows,
  options,
  fundamentals,
  ibkr,
  social,
  calendar,
  macro,
];

export const altHandlers: AltHandlers = Object.assign(
  {},
  ...domains.map((domain) => domain.handlers),
);

export const altWarmers: AltWarmer[] = domains.flatMap(
  (domain) => domain.warmers,
);
