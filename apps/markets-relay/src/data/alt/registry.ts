import type { AltHandlers, AltWarmer } from "./handler-types";
import * as archive from "./handlers/archive";
import * as congress from "./handlers/congress";
import * as edgar from "./handlers/edgar";
import * as gov from "./handlers/gov";
import * as market from "./handlers/market";
import * as markets from "./handlers/markets";
import * as news from "./handlers/news";
import * as rates from "./handlers/rates";
import * as sec from "./handlers/sec";
import * as shorts from "./handlers/shorts";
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
];

export const altHandlers: AltHandlers = Object.assign(
  {},
  ...domains.map((domain) => domain.handlers),
);

export const altWarmers: AltWarmer[] = domains.flatMap(
  (domain) => domain.warmers,
);
