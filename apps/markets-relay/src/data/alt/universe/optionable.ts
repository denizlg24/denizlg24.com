import { z } from "zod";
import { cached, peekCached } from "../cache";
import { altText } from "../http";
import { AltUnavailable } from "../types";

const LABEL = "Cboe";
const URL_ =
  "https://www.cboe.com/us/options/symboldir/equity-index-options/download";
/** Cboe lists options on over 5,000 symbols. */
const MIN_SYMBOLS = 2000;

/** The symbols of Cboe's directory: `"Company Name","SYMBOL",…`. */
export const parseDirectory = (csv: string) => [
  ...new Set(
    [...csv.matchAll(/^"(?:[^"]|"")*","([A-Z][A-Z0-9./-]*)"/gm)].map(
      ([, symbol = ""]) => symbol.replace(/[./]/g, "-"),
    ),
  ),
];

const SOURCE = "cboe-optionable";
const KEY = "symbols";
const symbolsSchema = z.array(z.string());
export const peekOptionable = () => peekCached(SOURCE, KEY, symbolsSchema);

/** Every US symbol with listed options, spelled as Yahoo does: BRK-B. */
export const optionableSymbols = () =>
  cached({
    source: SOURCE,
    key: KEY,
    ttlMs: 86_400_000,
    schema: symbolsSchema,
    versions: false,
    load: async () => {
      const symbols = parseDirectory(await altText(LABEL, URL_));
      if (symbols.length < MIN_SYMBOLS)
        throw new AltUnavailable(
          `${LABEL}'s directory holds only ${symbols.length} symbols.`,
        );
      return symbols;
    },
  });
