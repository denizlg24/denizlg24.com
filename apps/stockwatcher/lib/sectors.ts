/** GICS sector names (data/sp500.json) → Yahoo's, which profiles and holdings use. */
const fromGics: Record<string, string> = {
  "Information Technology": "Technology",
  "Health Care": "Healthcare",
  Financials: "Financial Services",
  "Consumer Discretionary": "Consumer Cyclical",
  "Consumer Staples": "Consumer Defensive",
  Materials: "Basic Materials",
};

export const yahooSector = (gics: string) => fromGics[gics] ?? gics;
