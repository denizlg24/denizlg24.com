import type { AltHandlers, AltWarmer } from "../handler-types";
import { macroBoard } from "../macro/board";
import { warmCalendar } from "../macro/calendar";
import { aiBuildout, gpuPrices, tokenUsage } from "../macro/compute";
import { fedPath } from "../macro/fed";
import { gdpNowcast } from "../macro/gdpnow";
import { marketGroups } from "../macro/groups";
import { marginDebt } from "../macro/margin";
import { earningsRevisions, warmRevisions } from "../macro/revisions";
import { surprises } from "../macro/surprises";

export const handlers: AltHandlers = {
  "macro.board": () => macroBoard(),
  "macro.surprises": () => surprises(),
  "fed.path": () => fedPath(),
  "gdp.nowcast": () => gdpNowcast(),
  "market.margin": () => marginDebt(),
  "market.revisions": () => earningsRevisions(),
  "market.groups": marketGroups,
  "ai.gpu": () => gpuPrices(),
  "ai.tokens": () => tokenUsage(),
  "ai.buildout": () => aiBuildout(),
};

const minutes = (count: number) => count * 60_000;

export const warmers: AltWarmer[] = [
  { name: "macro-calendar", everyMs: minutes(15), run: warmCalendar },
  { name: "macro-board", everyMs: minutes(30), run: macroBoard },
  { name: "fed-path", everyMs: minutes(20), run: fedPath },
  { name: "gdp-nowcast", everyMs: minutes(120), run: gdpNowcast },
  { name: "margin-debt", everyMs: minutes(720), run: marginDebt },
  { name: "earnings-revisions", everyMs: minutes(720), run: warmRevisions },
  { name: "ai-gpu", everyMs: minutes(60), run: gpuPrices },
  { name: "ai-tokens", everyMs: minutes(360), run: tokenUsage },
  { name: "ai-buildout", everyMs: minutes(720), run: aiBuildout },
];
