import "server-only";
import { generateText, isStepCount, Output } from "ai";
import { z } from "zod";
import { addScopedStep, guardScopedSpend } from "@/lib/billing/scope";
import { briefModel, gateway } from "./ai/config";
import { contractsForTicker } from "./alt/remote";
import { readExtract, writeExtract } from "./db";
import { quotes } from "./market";
import { relay } from "./relay-data";
import { relayDataset } from "./relay-datasets";
import { archive, sec, submission } from "./research";
import { secUrlText } from "./sec-data";
import {
  type Candidate,
  cachedLinks,
  cachedVerification,
  cachedWeb,
  extractionSchema,
  type Filing,
  type Link,
  type OwnDisclosure,
  type SupplyContext,
  type Verified,
  verificationSchema,
  type WebResearch,
  webExtractionSchema,
} from "./supply-chain-types";
import {
  evidence,
  normaliseName,
  normalizeName,
  searchResults,
} from "./supply-web";

const registrant = z
  .object({ ticker: z.string(), cik: z.string(), name: z.string() })
  .nullable();

/** The SEC registrant a free-text organisation name refers to, resolved by the relay. */
async function resolveName(name: string) {
  return (await relayDataset("entities.resolve", { name }, registrant)).data;
}

type TickerRow = { ticker: string; cik: string; title: string };

/**
 * Entries cached before links carried an origin get the one their reader
 * implies, instead of the schema's "filing" default.
 */
function withOrigin(value: unknown, origin: "filing" | "reverse"): unknown {
  const tag = (item: unknown) =>
    item && typeof item === "object" && !("origin" in item)
      ? { ...item, origin }
      : item;
  return Array.isArray(value) ? value.map(tag) : tag(value);
}

async function tickerIndex() {
  const data = await sec<
    Record<string, { ticker: string; cik_str: number; title: string }>
  >("www.sec.gov", "/files/company_tickers.json", 86400);
  const rows: TickerRow[] = Object.values(data).map((item) => ({
    ticker: item.ticker,
    cik: String(item.cik_str),
    title: item.title,
  }));
  const byName = new Map<string, TickerRow>();
  for (const row of rows) {
    const key = normalizeName(row.title);
    if (key && !byName.has(key)) byName.set(key, row);
  }
  return {
    byTicker: new Map(rows.map((row) => [row.ticker, row])),
    byCik: new Map(rows.map((row) => [row.cik, row])),
    byName,
  };
}

function matchTicker(
  name: string,
  index: Awaited<ReturnType<typeof tickerIndex>>,
) {
  const key = normalizeName(name);
  if (!key || /^unnamed/.test(key)) return null;
  return index.byName.get(key)?.ticker ?? null;
}

/**
 * Name to search other filings for. "NVIDIA CORP" is searched as "NVIDIA":
 * filings write the brand, almost never the conformed name with its suffix.
 * A one-word name shorter than four letters is too noisy and keeps the suffix.
 */
function searchName(title: string) {
  const short = normaliseName(title);
  if (!short) return title;
  const words = short.split(" ");
  const brand = words.length > 1 ? short : words[0];
  return brand.length >= 4 ? titleCase(brand) : title;
}

const titleCase = (text: string) =>
  text.toLowerCase().replace(/\b([a-z])/g, (letter) => letter.toUpperCase());

/**
 * The SEC registrant behind a listing: the ticker itself, the home ticker of
 * a foreign line whose name agrees (ASML.AS → ASML's 20-F), or the registrant
 * the listing's company name resolves to (7203.T → Toyota's TM).
 */
export async function filerFor(
  ticker: string,
): Promise<(TickerRow & { via: "listing" | "name" }) | null> {
  const index = await tickerIndex();
  const direct = index.byTicker.get(ticker);
  if (direct) return { ...direct, via: "listing" };
  const name = await listingName(ticker);
  if (!name) return null;
  // The issuer the listing's name resolves to wins; the home ticker of a
  // foreign line is used only when its full name is the same company.
  const resolved = await resolveName(name).catch(() => null);
  const row = resolved ? index.byTicker.get(resolved.ticker) : undefined;
  if (row) return { ...row, via: "name" };
  const home = index.byTicker.get(ticker.split(/[.-]/)[0]);
  return home && sameCompany(home.title, name)
    ? { ...home, via: "name" }
    : null;
}

async function listingName(ticker: string) {
  try {
    return (await relay.instrument(ticker)).symbol.name;
  } catch {
    const [quote] = await quotes([ticker]).catch(() => []);
    return quote?.name ?? null;
  }
}

/** Same company by full name once suffixes are dropped, never by a shared first word. */
function sameCompany(a: string, b: string) {
  const left = normalizeName(a);
  return Boolean(left) && left === normalizeName(b);
}

async function latestAnnual(cik: string, ticker: string | null) {
  const record = await submission(cik);
  const recent = record.filings.recent;
  const index = recent.form.findIndex((form) =>
    /^(10-K|20-F|40-F)$/.test(form),
  );
  if (index < 0) return null;
  const filing: Filing = {
    cik,
    name: record.name,
    ticker,
    form: recent.form[index],
    filed: recent.filingDate[index],
    accession: recent.accessionNumber[index],
    url: `https://www.sec.gov${archive(cik, recent.accessionNumber[index])}/${recent.primaryDocument[index]}`,
  };
  return filing;
}

const entities: Record<string, string> = {
  amp: "&",
  nbsp: " ",
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
  rsquo: "’",
  lsquo: "‘",
  ldquo: "“",
  rdquo: "”",
  mdash: "—",
  ndash: "–",
};

async function filingText(url: string) {
  return (await secUrlText(url))
    .replace(/<ix:header[\s\S]*?<\/ix:header>/gi, " ")
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|tr|li|h\d)>/gi, ". ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#(\d+);/g, (_, code: string) =>
      String.fromCodePoint(Number(code)),
    )
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) =>
      String.fromCodePoint(parseInt(code, 16)),
    )
    .replace(/&([a-z]+);/gi, (match, name: string) => entities[name] ?? match)
    .replace(/\s+/g, " ");
}

function excerpts(
  text: string,
  patterns: RegExp[],
  radius = 450,
  cap = 24_000,
) {
  const spans: [number, number][] = [];
  for (const pattern of patterns) {
    const global = new RegExp(
      pattern.source,
      `${pattern.flags.replace("g", "")}g`,
    );
    for (const match of text.matchAll(global)) {
      const at = match.index ?? 0;
      spans.push([
        Math.max(0, at - radius),
        Math.min(text.length, at + radius),
      ]);
      if (spans.length > 120) break;
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const span of spans) {
    const last = merged.at(-1);
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
    else merged.push([...span]);
  }
  let total = 0;
  const parts: string[] = [];
  for (const [start, end] of merged) {
    if (total > cap) break;
    parts.push(`[…] ${text.slice(start, end)} […]`);
    total += end - start;
  }
  return parts.join("\n\n");
}

const comparable = (text: string) =>
  text
    .toLowerCase()
    .replace(/[“”"]/g, '"')
    .replace(/[‘’']/g, "'")
    .replace(/\s+/g, " ")
    .trim();

/** Keeps a model claim only if its quote is really in the filing. */
function grounded(quote: string, source: string) {
  const needle = comparable(quote).replace(/^\.+|\.+$/g, "");
  return needle.length >= 20 && comparable(source).includes(needle);
}

const ownPatterns = [
  /(accounted for|represented|comprised|constituted)[^.]{0,160}(%|percent)/i,
  /(largest|significant|major|principal|key) customers?/i,
  /(sole|single|limited)[- ]sources?d?/i,
  /(key|principal|significant|major|critical) (suppliers?|vendors?|manufacturers?)/i,
  /customer concentration/i,
  /concentration of (credit )?risk/i,
  /\b(foundr(y|ies)|contract manufactur\w*|outsourc\w* (assembly|manufactur\w*)|original design manufactur\w*)/i,
  /\b(distributors?|resellers?|channel partners?)\b[^.]{0,80}(accounted|represented|significant)/i,
  /\b(customers|suppliers|partners) (include|such as|including)\b/i,
  /\b(strategic|long-term) (partnership|alliance|supply agreement|collaboration)/i,
];

/** Filing and web links already extracted for a ticker; never runs a model or a search. */
export async function cachedSupplyLinks(ticker: string): Promise<Link[]> {
  const filer = await filerFor(ticker).catch(() => null);
  if (!filer) return [];
  const [own, web] = await Promise.all([
    latestAnnual(filer.cik, filer.ticker)
      .then(async (filing) =>
        filing
          ? cachedLinks.safeParse(
              withOrigin(
                await readExtract(`own:v2:${filing.accession}`),
                "filing",
              ),
            )
          : null,
      )
      .catch(() => null),
    readExtract(webKey(filer.ticker))
      .then((value) => cachedWeb.safeParse(value))
      .catch(() => null),
  ]);
  return [
    ...(own?.success ? own.data : []),
    ...(web?.success ? web.data.links : []),
  ];
}

export async function ownDisclosure(
  ticker: string,
): Promise<OwnDisclosure | null> {
  const index = await tickerIndex();
  const row = await filerFor(ticker);
  if (!row) return null;
  const filing = await latestAnnual(row.cik, row.ticker);
  if (!filing) return null;
  const key = `own:v2:${filing.accession}`;
  const cached = cachedLinks.safeParse(
    withOrigin(await readExtract(key), "filing"),
  );
  if (cached.success) return { filing, links: cached.data };
  const text = await filingText(filing.url);
  const context = excerpts(text, ownPatterns);
  let links: Link[] = [];
  if (context) {
    await guardScopedSpend(context);
    const { output } = await generateText({
      onStepEnd: addScopedStep,
      model: briefModel(),
      output: Output.object({ schema: extractionSchema }),
      prompt: `These are excerpts from ${filing.name}'s ${filing.form} filed ${filing.filed}.
List the named commercial relationships it discloses: customers (who buy from ${filing.name}), suppliers or contract manufacturers (who sell to it), and strategic partners. Include customers that are described only by revenue share (e.g. "one customer accounted for 14% of net sales") as "Unnamed customer".
Only use facts stated in the excerpts. For each one, copy the supporting sentence verbatim into quote. Revenue share must be a fraction of ${filing.name}'s revenue (14% -> 0.14), the most recent period disclosed. Skip generic mentions (e.g. "our customers") and governments unless named with a share.

${context}`,
    });
    links = output.relationships
      .filter((item) => grounded(item.quote, text))
      .map((item) => ({
        counterparty: item.counterparty,
        ticker: matchTicker(item.counterparty, index),
        role: item.relation,
        share: item.share,
        shareOf: "company" as const,
        period: item.period,
        quote: item.quote,
        source: filing,
        origin: "filing" as const,
      }));
  }
  await writeExtract(key, links);
  return { filing, links };
}

type SearchHit = {
  _source: {
    ciks: string[];
    display_names: string[];
    file_type: string;
    file_date: string;
    sics?: string[];
    adsh: string;
  };
};

async function fullText(query: string) {
  const start = new Date();
  start.setUTCMonth(start.getUTCMonth() - 18);
  const url = new URL("https://efts.sec.gov/LATEST/search-index");
  url.search = new URLSearchParams({
    q: query,
    forms: "10-K,20-F,40-F",
    dateRange: "custom",
    startdt: start.toISOString().slice(0, 10),
    enddt: new Date().toISOString().slice(0, 10),
  }).toString();
  const data = await sec<{ hits?: { hits?: SearchHit[] } }>(
    "efts.sec.gov",
    `${url.pathname}${url.search}`,
    86400,
  );
  return data.hits?.hits ?? [];
}

/**
 * Other listed companies whose annual report names this one next to
 * customer or supplier language. Unverified until checked one by one.
 */
export async function candidates(ticker: string): Promise<Candidate[]> {
  const index = await tickerIndex();
  const row = await filerFor(ticker);
  if (!row) return [];
  const name = searchName(row.title);
  const [customers, suppliers] = await Promise.all([
    Promise.all(
      [
        '"largest customers"',
        '"largest customer"',
        '"significant customers"',
      ].map((phrase) => fullText(`"${name}" ${phrase}`).catch(() => [])),
    ).then((lists) => lists.flat()),
    fullText(`"${name}" supplier`).catch(() => []),
  ]);
  const seen = new Set<string>([row.cik]);
  const out: Candidate[] = [];
  for (const [hits, query] of [
    [customers, "customers"],
    [suppliers, "suppliers"],
  ] as const) {
    for (const hit of hits) {
      const source = hit._source;
      const cik = String(Number(source.ciks[0]));
      const listed = index.byCik.get(cik);
      const sic = source.sics?.[0] ?? "";
      if (
        !listed ||
        seen.has(cik) ||
        !/^(10-K|20-F|40-F)$/.test(source.file_type) ||
        sic.startsWith("6") ||
        normalizeName(listed.title).startsWith(normalizeName(name))
      )
        continue;
      seen.add(cik);
      out.push({
        cik,
        name: listed.title,
        ticker: listed.ticker,
        form: source.file_type,
        filed: source.file_date,
        accession: source.adsh,
        url: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${cik}&type=10-K`,
        query,
      });
    }
  }
  return out.slice(0, 14);
}

export async function verify(ticker: string, cik: string): Promise<Verified> {
  const index = await tickerIndex();
  const target = await filerFor(ticker);
  const listed = index.byCik.get(cik);
  if (!target || !listed) throw new Error("Unknown company.");
  const filing = await latestAnnual(cik, listed.ticker);
  const candidate: Candidate = {
    cik,
    name: listed.title,
    ticker: listed.ticker,
    form: filing?.form ?? "10-K",
    filed: filing?.filed ?? "",
    accession: filing?.accession ?? "",
    url: filing?.url ?? "",
    query: "customers",
  };
  if (!filing) return { candidate, link: null };
  const key = `rel:v1:${filing.accession}:${target.cik}`;
  const stored = await readExtract(key);
  const cached = cachedVerification.safeParse(
    stored && typeof stored === "object" && "link" in stored
      ? { ...stored, link: withOrigin(stored.link, "reverse") }
      : stored,
  );
  if (cached.success) return { candidate, link: cached.data.link };
  const text = await filingText(filing.url);
  const name = searchName(target.title);
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const context = excerpts(text, [new RegExp(escaped, "i")], 600, 9_000);
  let link: Link | null = null;
  if (context) {
    await guardScopedSpend(context);
    const { output } = await generateText({
      onStepEnd: addScopedStep,
      model: briefModel(),
      output: Output.object({ schema: verificationSchema }),
      prompt: `FILER: ${filing.name}. TARGET: ${target.title}.
From these excerpts of the filer's ${filing.form} (filed ${filing.filed}), what is the FILER's commercial relationship to the TARGET? "supplier" if the filer sells products or services to the target (the target is its customer); "customer" if the filer buys from the target; "partner" for joint ventures or alliances; "competitor" if named as a competitor; otherwise "mention".
If the filer states what share of its revenue comes from the target, give it as a fraction. Copy the single best supporting sentence verbatim.

${context}`,
    });
    if (output.relation !== "mention" && grounded(output.quote, text)) {
      link = {
        counterparty: listed.title,
        ticker: listed.ticker,
        role: output.relation,
        share: output.share,
        shareOf: "counterparty",
        period: output.period,
        quote: output.quote,
        source: filing,
        origin: "reverse",
      };
    }
  }
  await writeExtract(key, { link });
  return { candidate, link };
}

const usd = (value: number) =>
  `$${Math.abs(value) >= 1e9 ? `${(value / 1e9).toFixed(1)}B` : Math.abs(value) >= 1e6 ? `${(value / 1e6).toFixed(1)}M` : Math.round(value).toLocaleString("en-US")}`;

async function settle<T>(work: Promise<T>) {
  try {
    return { value: await work };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Unavailable",
    };
  }
}

/**
 * The relationships that need no model: Yahoo's similar companies as
 * competitors, and federal agencies as customers from USAspending awards.
 */
export async function context(ticker: string): Promise<SupplyContext> {
  const filer = await filerFor(ticker).catch(() => null);
  const today = new Date().toISOString().slice(0, 10);
  const [peers, contracts] = await Promise.all([
    settle(relay.peers(ticker)),
    filer
      ? settle(contractsForTicker(filer.ticker, 2))
      : Promise.resolve({ error: "Not an SEC registrant" }),
  ]);
  const links: Link[] = [];
  const sources: SupplyContext["sources"] = [];

  if ("value" in peers && peers.value) {
    const own = peers.value;
    const candidates = own.peers.map((item) => item.ticker).slice(0, 12);
    const profiles = await Promise.all(
      candidates.map(async (peer) => ({
        peer,
        profile: (await settle(relay.instrument(peer))).value ?? null,
      })),
    );
    // Yahoo's list is "people also watch": keep only names in the same
    // industry, or the same sector when the industry leaves too few.
    const sameIndustry = profiles.filter(
      (item) => own.industry && item.profile?.profile.industry === own.industry,
    );
    const sameSector = profiles.filter(
      (item) => own.sector && item.profile?.profile.sector === own.sector,
    );
    const kept = sameIndustry.length >= 2 ? sameIndustry : sameSector;
    const symbols = kept.map((item) => item.peer);
    for (const { peer, profile } of kept) {
      const industry = profile?.profile.industry;
      links.push({
        counterparty: profile?.symbol.name ?? peer,
        ticker: peer,
        role: "competitor",
        share: null,
        shareOf: "company",
        period: null,
        quote:
          industry && industry === own.industry
            ? `Same industry as ${ticker}: ${industry}.`
            : `Same sector as ${ticker}: ${own.sector ?? "—"}${industry ? `, industry ${industry}` : ""}.`,
        source: {
          cik: "",
          name: "Yahoo Finance",
          ticker: null,
          form: "Peers",
          filed: today,
          accession: `peers:${ticker}`,
          url: `https://finance.yahoo.com/quote/${encodeURIComponent(peer)}/profile/`,
        },
        origin: "peers",
      });
    }
    sources.push({
      origin: "peers",
      label: "Industry peers",
      count: symbols.length,
    });
  } else
    sources.push({
      origin: "peers",
      label: "Industry peers",
      count: 0,
      error: "error" in peers ? peers.error : undefined,
    });

  if ("value" in contracts && contracts.value) {
    const { actions } = contracts.value.data;
    const byAgency = new Map<
      string,
      {
        amount: number;
        awards: number;
        recipients: Set<string>;
        top: (typeof actions)[number];
      }
    >();
    for (const action of actions) {
      const agency = action.subAgency || action.agency;
      if (!agency) continue;
      const entry = byAgency.get(agency);
      if (!entry)
        byAgency.set(agency, {
          amount: action.amount,
          awards: 1,
          recipients: new Set([action.recipient]),
          top: action,
        });
      else {
        entry.amount += action.amount;
        entry.awards += 1;
        entry.recipients.add(action.recipient);
        if (action.amount > entry.top.amount) entry.top = action;
      }
    }
    const agencies = [...byAgency.entries()]
      .sort((a, b) => b[1].amount - a[1].amount)
      .slice(0, 6);
    // Each total names every recipient behind it, and the largest action
    // names its own, so no amount is pinned on the wrong subsidiary.
    for (const [agency, entry] of agencies)
      links.push({
        counterparty: agency,
        ticker: null,
        role: "customer",
        share: null,
        shareOf: "company",
        period: `Last ${contracts.value.data.windowDays} days`,
        quote: `${usd(entry.amount)} obligated to ${[...entry.recipients].join(", ")} across ${entry.awards} contract action${entry.awards === 1 ? "" : "s"}; largest ${usd(entry.top.amount)} to ${entry.top.recipient} on ${entry.top.date}${entry.top.description ? `: ${entry.top.description.slice(0, 140)}` : ""}.`,
        source: {
          cik: "",
          name: "USAspending.gov",
          ticker: null,
          form: "Contracts",
          filed: entry.top.date,
          accession: entry.top.awardId,
          url: entry.top.url ?? "https://www.usaspending.gov/search",
        },
        origin: "government",
      });
    sources.push({
      origin: "government",
      label: "Federal contracts",
      count: agencies.length,
    });
  } else
    sources.push({
      origin: "government",
      label: "Federal contracts",
      count: 0,
      error: "error" in contracts ? contracts.error : undefined,
    });

  return {
    filer: filer
      ? {
          ticker: filer.ticker,
          cik: filer.cik,
          name: filer.title,
          via: filer.via,
        }
      : null,
    links,
    sources,
  };
}

const webKey = (ticker: string) => `web:v1:${ticker}`;

/**
 * Suppliers, customers, partners and competitors gathered from web search.
 * The model searches, then a second call extracts relationships from the
 * collected results only; each must cite a result whose own title or snippet
 * names the counterparty, and that text becomes its evidence. Shared across
 * users like filing extraction; `refresh` re-runs it.
 */
export async function webResearch(
  ticker: string,
  mode: "cached" | "run" | "refresh",
): Promise<WebResearch | null> {
  const filer = await filerFor(ticker).catch(() => null);
  const key = webKey(filer?.ticker ?? ticker);
  if (mode !== "refresh") {
    const cached = cachedWeb.safeParse(await readExtract(key));
    if (cached.success) return cached.data;
    if (mode === "cached") return null;
  }
  const name = (await listingName(ticker)) ?? filer?.title ?? ticker;
  const brief = `Research the supply chain of ${name} (${ticker}). Use the search tool four to six times with focused queries: its major suppliers and contract manufacturers, its largest customers and their share of revenue, key partners and joint ventures, and main competitors. Prefer recent annual reports, investor presentations, reputable press and industry analysis. Only search; do not write an answer.`;
  await guardScopedSpend(brief);
  const search = await generateText({
    onStepEnd: addScopedStep,
    model: briefModel(),
    tools: {
      webSearch: gateway().tools.perplexitySearch({
        maxResults: 8,
        maxTokensPerPage: 400,
        maxTokens: 4000,
      }),
    },
    stopWhen: isStepCount(4),
    prompt: brief,
  });
  const { results, errors } = searchResults(search.steps);
  if (!results.length && errors.length)
    throw new Error(
      `Web search failed (${[...new Set(errors)].join(", ")}). Previous research is kept; try again shortly.`,
    );
  const queries = search.steps.flatMap((step) =>
    step.toolCalls.flatMap((call) =>
      call.input && typeof call.input === "object" && "query" in call.input
        ? [String(call.input.query)]
        : [],
    ),
  );
  let links: Link[] = [];
  if (results.length) {
    const listing = results
      .map(
        (item, index) =>
          `[${index}] ${item.title}${item.date ? ` (${item.date})` : ""}\n${item.url}\n${item.snippet}`,
      )
      .join("\n\n");
    await guardScopedSpend(listing);
    const { output } = await generateText({
      onStepEnd: addScopedStep,
      model: briefModel(),
      output: Output.object({ schema: webExtractionSchema }),
      prompt: `These are web search results about ${name} (${ticker}).
List the companies they show in a commercial relationship with ${name}: suppliers and contract manufacturers (sell to ${name}), customers (buy from ${name}), partners (joint ventures, alliances, co-development) and competitors. Use only what a result states; cite the index of the result that supports each one. Name each counterparty as companies are usually written. Skip ${name} itself, investors, analysts, index providers and generic groups ("hyperscalers", "OEMs").

${listing}`,
    });
    const index = await tickerIndex();
    const seen = new Set<string>();
    for (const item of output.relationships) {
      const result = results[item.result];
      if (!result) continue;
      const quote = evidence(result, item.counterparty);
      if (!quote) continue;
      const id = `${item.relation}:${normalizeName(item.counterparty)}`;
      if (seen.has(id) || sameCompany(item.counterparty, name)) continue;
      const resolved =
        matchTicker(item.counterparty, index) ??
        (await resolveName(item.counterparty).catch(() => null))?.ticker ??
        null;
      if (resolved && filer && resolved === filer.ticker) continue;
      seen.add(id);
      let host = result.url;
      try {
        host = new URL(result.url).hostname.replace(/^www\./, "");
      } catch {}
      links.push({
        counterparty: item.counterparty,
        ticker: resolved,
        role: item.relation,
        // Only a customer's share is a share of this company's revenue.
        share: item.relation === "customer" ? item.share : null,
        shareOf: "company",
        period: null,
        quote: item.what ? `${item.what}. “${quote}”` : `“${quote}”`,
        source: {
          cik: "",
          name: host,
          ticker: null,
          form: "Web",
          // Unknown publication dates stay unknown; the run date is researchedAt.
          filed: (result.date ?? "").slice(0, 10),
          accession: result.url,
          url: result.url,
        },
        origin: "web",
      });
    }
    links = links.slice(0, 40);
  }
  const research: WebResearch = {
    researchedAt: new Date().toISOString(),
    queries: queries.slice(0, 12),
    links,
  };
  await writeExtract(key, research);
  return research;
}
