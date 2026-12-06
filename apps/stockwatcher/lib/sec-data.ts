import "server-only";
import { z } from "zod";
import { relayDataset } from "./relay-datasets";

const COMPANY_FACTS_TTL = 6 * 3600;

/** A sec.gov, data.sec.gov or efts.sec.gov JSON document through the relay's rate-limited, cached fetch. */
export async function secJson<T>(
  host: string,
  path: string,
  ttl = 3600,
): Promise<T> {
  return (await relayDataset<T>("sec.json", { host, path, ttl })).data;
}

/** A sec.gov document (filing HTML, XML) as text. */
export async function secText(
  host: string,
  path: string,
  ttl = 3600,
): Promise<string> {
  return (await relayDataset("sec.text", { host, path, ttl }, z.string())).data;
}

/** Same as `secText`, for a full https URL on one of the SEC hosts. */
export function secUrlText(url: string, ttl?: number) {
  const { hostname, pathname, search } = new URL(url);
  return secText(hostname, `${pathname}${search}`, ttl);
}

const company = z.object({ cik: z.string(), name: z.string() }).nullable();

export async function lookupCik(symbol: string) {
  return (await relayDataset("sec.company", { symbol }, company)).data;
}

/** Every SEC-registered ticker with its CIK and conformed company name. */
export async function allTickers(): Promise<
  { ticker: string; cik: string; name: string }[]
> {
  const tickers = z.array(
    z.object({ ticker: z.string(), cik: z.string(), name: z.string() }),
  );
  return (await relayDataset("sec.tickers", {}, tickers)).data;
}

export type FactEntry = {
  val: number;
  end: string;
  start?: string;
  fy?: number;
  fp?: string;
  form: string;
  filed: string;
  accn: string;
};

export type CompanyFacts = {
  entityName: string;
  facts: Record<string, Record<string, { units: Record<string, FactEntry[]> }>>;
};

export async function fetchCompanyFacts(cik: string): Promise<CompanyFacts> {
  return secJson<CompanyFacts>(
    "data.sec.gov",
    `/api/xbrl/companyfacts/CIK${cik.padStart(10, "0")}.json`,
    COMPANY_FACTS_TTL,
  );
}
