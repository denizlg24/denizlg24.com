import type { MacroObservation } from "../../fred";
import { fredSeries } from "../../fred";
import { curveHistory } from "../../treasury";
import type { AltHandlers, AltWarmer } from "../handler-types";
import { indicators, sectorGroups } from "../indicators";
import { treasuryAuctions } from "../rates/auctions";
import { cotBoard, cotHistory, isCotGroup } from "../rates/cot";
import type { ParCurveHistory } from "../rates/types";
import { AltBadRequest, type AltResult, AltUnavailable } from "../types";

function group(params: URLSearchParams) {
  const value = params.get("group") ?? "commodities";
  if (!isCotGroup(value))
    throw new AltBadRequest("group must be commodities or treasuries.");
  return value;
}

async function parCurve(years: number): Promise<AltResult<ParCurveHistory>> {
  const rows = await curveHistory(years).catch((error: unknown) => {
    throw new AltUnavailable(
      error instanceof Error ? error.message : "Treasury curve unavailable.",
    );
  });
  const tenors = [...new Set(rows.flatMap((row) => Object.keys(row.yields)))];
  return {
    data: {
      tenors,
      rows: rows.map((row) => ({
        date: row.date,
        yields: row.yields as Record<string, number>,
      })),
    },
    source: "U.S. Treasury daily par yield curve",
    asOf: rows.at(-1)?.date ?? null,
    fetchedAt: Date.now(),
    stale: false,
  };
}

async function fred(
  params: URLSearchParams,
): Promise<AltResult<{ id: string; observations: MacroObservation[] }>> {
  const id = params.get("id")?.trim().toUpperCase() ?? "";
  if (!/^[A-Z0-9]{2,30}$/.test(id))
    throw new AltBadRequest("id must be a FRED series id.");
  const from = params.get("from") ?? undefined;
  if (from !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(from))
    throw new AltBadRequest("from must be YYYY-MM-DD.");
  const series = await fredSeries(id, from).catch((error: unknown) => {
    const message =
      error instanceof Error ? error.message : "FRED is unavailable.";
    throw new AltUnavailable(message, /no series/.test(message) ? 404 : 502);
  });
  return {
    data: { id, observations: series.observations },
    source: "Federal Reserve Bank of St. Louis (FRED)",
    asOf: series.observations.at(-1)?.date ?? null,
    fetchedAt: Date.now(),
    stale: false,
  };
}

export const handlers: AltHandlers = {
  "fred.series": fred,
  "market.indicators": indicators,
  "market.sectors": sectorGroups,
  "cot.board": (p) => cotBoard(group(p)),
  "cot.history": (p) => {
    const code = p.get("code")?.trim();
    if (!code) throw new AltBadRequest("code is required.");
    return cotHistory(group(p), code);
  },
  "treasury.auctions": () => treasuryAuctions(),
  "treasury.curve": (p) => {
    const raw = Number(p.get("years") ?? "2");
    if (!Number.isInteger(raw) || raw < 0 || raw > 10)
      throw new AltBadRequest("years must be an integer from 0 to 10.");
    return parCurve(raw);
  },
};

const minutes = (n: number) => n * 60_000;

export const warmers: AltWarmer[] = [
  ...["gpu", "tokens", "gpuindex", "tokenhistory"].map((feed) => ({
    name: `ai-infrastructure-${feed}`,
    everyMs: minutes(60),
    run: () => indicators(new URLSearchParams({ feed })),
  })),
  {
    name: "cftc-cot",
    everyMs: minutes(360),
    run: () => Promise.all([cotBoard("commodities"), cotBoard("treasuries")]),
  },
  { name: "treasury-auctions", everyMs: minutes(120), run: treasuryAuctions },
];
