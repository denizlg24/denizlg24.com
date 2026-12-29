import { plain } from "../../news/feed";
import { readDocument, writeDocument } from "../../store";
import { wsbTop } from "../archive/archive";
import { singleFlight, startInBackground } from "../background";
import { cached } from "../cache";
import { altText } from "../http";
import { type AltResult, AltUnavailable } from "../types";
import {
  type WsbTalk,
  type WsbTalkBoard,
  wsbTalkBoardSchema,
  wsbTalkSchema,
} from "./types";

/**
 * Reddit refuses servers, so what its users say about a ticker is read from
 * ApeWisdom's page for it: how many comments it counts as positive and the
 * words around the ticker over the last 24 hours.
 */
const LABEL = "ApeWisdom (Reddit, last 24 hours)";
const SOURCE = "apewisdom.talk";
const HOUR = 3_600_000;
const BOARD_SIZE = 40;

const FILLER = new Set(
  "the and for are you this that with have has had from but not was were can its your his her she him our who how which these those because does did doing done let may might than too yet per via into onto up down more even before out until after still over just like get got going back off into than then them they there their what when will would could should about been being only also much very some any all one two day week today now new make made need want think know see say said people thing things stock stocks market way time good bad really right again why never ticker above below entry while few isn every literally better plus lmao lol anyone everyone someone always maybe actually thoughts bought sold sell buy it's i'm don't".split(
    " ",
  ),
);

/** Shown to the public beside each ticker, so swearing is left out. */
const COARSE =
  /fuck|shit|bitch|retard|regard|cunt|dick|cock|pussy|faggot|\bass(hole)?\b|nigg|whore|slut/;

export function parseTalk(symbol: string, html: string): WsbTalk {
  const text = plain(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " "));
  const figure = (pattern: RegExp) => {
    const raw = text.match(pattern)?.[1]?.replace(/,/g, "");
    const value = raw ? Number(raw) : Number.NaN;
    return Number.isFinite(value) ? value : null;
  };
  const words =
    text.match(/Nearby keywords:\s*((?:\S+\s+x\d+\s*)+)/)?.[1] ?? "";
  return {
    symbol,
    mentions: figure(/\(last 24h\)\s+Mentions\s+([\d,]+)/),
    upvotes: figure(/Upvotes\s+([\d,]+)/),
    users: figure(/mentioning users\s+([\d,]+)/),
    positive: figure(/Overall Sentiment\s+(\d+)%/),
    wsbPositive: figure(/Sentiment on WSB\s+(\d+)%/),
    keywords: [...words.matchAll(/(\S+)\s+x(\d+)/g)].flatMap((match) => {
      const word = (match[1] ?? "").toLowerCase();
      return word.length < 3 || FILLER.has(word) || COARSE.test(word)
        ? []
        : [{ word, count: Number(match[2]) }];
    }),
  };
}

export async function wsbTalk(symbol: string): Promise<AltResult<WsbTalk>> {
  if (!/^[A-Z]{1,6}(-[A-Z])?$/.test(symbol))
    throw new AltUnavailable("ApeWisdom follows US tickers only.", 404, false);
  const cache = await cached({
    source: SOURCE,
    key: symbol,
    ttlMs: HOUR,
    schema: wsbTalkSchema,
    load: async () => {
      const talk = parseTalk(
        symbol,
        await altText(
          "ApeWisdom",
          `https://apewisdom.io/stocks/${symbol.replace("-", ".")}/`,
          { headers: { "User-Agent": "markets-relay-archive" } },
        ),
      );
      if (talk.mentions === null && talk.positive === null)
        throw new AltUnavailable("ApeWisdom has nothing on it.", 404, false);
      return talk;
    },
  });
  return {
    data: cache.value,
    source: LABEL,
    asOf: null,
    fetchedAt: cache.fetchedAt,
    stale: cache.stale,
  };
}

async function buildBoard() {
  const rows: WsbTalk[] = [];
  const top = await wsbTop("wallstreetbets", BOARD_SIZE);
  for (const { ticker } of top.data.rows) {
    const talk = await wsbTalk(ticker.replace(".", "-")).catch(() => null);
    if (talk) rows.push(talk.data);
    await Bun.sleep(1000);
  }
  if (!rows.length) throw new Error("ApeWisdom gave no ticker pages.");
  await writeDocument(SOURCE, "*board", { rows } satisfies WsbTalkBoard, {
    versions: false,
  });
}
const fresh = (fetchedAt: number) => Date.now() - fetchedAt < HOUR;

export async function warmTalk() {
  const stored = await readDocument(SOURCE, "*board");
  if (stored && fresh(stored.fetchedAt)) return;
  await singleFlight("wsb-talk", buildBoard);
}

export async function wsbTalkBoard(): Promise<AltResult<WsbTalkBoard>> {
  const stored = await readDocument(SOURCE, "*board");
  const parsed = stored ? wsbTalkBoardSchema.safeParse(stored.value) : null;
  if (!stored || !fresh(stored.fetchedAt))
    startInBackground("wsb-talk", buildBoard);
  if (!stored || !parsed?.success)
    throw new AltUnavailable("Reddit's talk is being read.", 503);
  return {
    data: parsed.data,
    source: LABEL,
    asOf: null,
    fetchedAt: stored.fetchedAt,
    stale: Date.now() - stored.fetchedAt > 3 * HOUR,
  };
}
