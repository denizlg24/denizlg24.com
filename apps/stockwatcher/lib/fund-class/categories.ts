/**
 * The groups a fund can be filed under, in Morningstar's US names (see `plainCategory`), so that a
 * derived category and a published one share a filter. Each says what belongs
 * in it. A few European ones have no US name.
 */
export const fundCategories: Record<string, string> = {
  "Large Blend":
    "Broad US large-cap or total US market shares: S&P 500, MSCI USA",
  "Large Growth": "US large-cap growth shares, Nasdaq-100",
  "Large Value": "US large-cap value or dividend shares",
  "Mid-Cap Blend": "US mid-cap shares",
  "Mid-Cap Growth": "US mid-cap growth shares",
  "Mid-Cap Value": "US mid-cap value shares",
  "Small Blend": "US small-cap shares, Russell 2000",
  "Small Growth": "US small-cap growth shares",
  "Small Value": "US small-cap value shares",
  "Global Large-Stock Blend":
    "Shares of the whole world including the US: MSCI World, ACWI, All-World",
  "Global Large-Stock Growth": "Growth or quality shares of the whole world",
  "Global Large-Stock Value": "Value or dividend shares of the whole world",
  "Global Small/Mid Stock": "Small and mid caps of the whole world",
  "Foreign Large Blend":
    "Developed or world markets outside the US: EAFE, World ex USA",
  "Foreign Large Growth": "Growth shares outside the US",
  "Foreign Large Value": "Value or dividend shares outside the US",
  "Foreign Small/Mid Blend": "Small and mid caps outside the US",
  "Foreign Small/Mid Value": "Small and mid-cap value shares outside the US",
  "Europe Stock":
    "Shares across Europe or the eurozone: STOXX 600, EURO STOXX 50, MSCI EMU",
  "Germany Stock": "German shares: DAX, MDAX",
  "UK Stock": "British shares: FTSE 100, FTSE 250",
  "Switzerland Stock": "Swiss shares: SMI, SPI",
  "France Stock": "French shares: CAC 40",
  "Japan Stock": "Japanese shares",
  "Greater China Region": "Shares of China, Hong Kong or Taiwan",
  "India Equity": "Indian shares",
  "Pacific/Asia ex-Japan Stock":
    "Shares across Asia or the Pacific without Japan",
  "Diversified Emerging Markets": "Shares across emerging markets",
  "Focused Region":
    "Shares of one other country or region: Korea, Brazil, Italy, Latin America, Canada",
  Technology:
    "Technology, semiconductor, software, AI, robotics or cybersecurity shares",
  Health: "Health care, biotech or medical shares",
  Financial: "Banks, insurers and other financial shares",
  Industrials: "Industrial, defence, aerospace or transport shares",
  Communications: "Media, telecom or communication services shares",
  "Consumer Cyclical":
    "Consumer discretionary, travel, gaming or luxury shares",
  "Consumer Defensive": "Consumer staples, food and beverage shares",
  Utilities: "Utility shares",
  "Equity Energy": "Oil, gas and other energy shares",
  "Energy Limited Partnership": "Pipelines and MLPs",
  "Natural Resources": "Miners, metals, water, timber or materials shares",
  "Equity Precious Metals": "Gold and silver miners' shares",
  Infrastructure: "Infrastructure shares",
  "Real Estate": "US property shares and REITs",
  "Global Real Estate": "Property shares and REITs outside the US or worldwide",
  "Miscellaneous Sector":
    "Clean energy, batteries, nuclear, climate and other themes across sectors",
  "Equity Digital Assets": "Shares of blockchain and crypto companies",
  "Digital Assets": "Bitcoin, ether and other crypto itself",
  "Leveraged Equity":
    "A leveraged long position, 2x or 3x, in shares, an index or one company",
  "Inverse Equity":
    "A short or inverse position in shares, an index or one company",
  "Leveraged Commodities": "A leveraged long position in a commodity",
  "Inverse Commodities": "A short or inverse position in a commodity",
  "Leveraged Debt": "A leveraged long position in bonds",
  "Inverse Debt": "A short or inverse position in bonds",
  "Miscellaneous Trading":
    "Volatility, VIX, or leveraged crypto and currencies",
  "Derivative Income":
    "Option income: covered calls, buy-write, premium income, YieldMax",
  "Defined Outcome": "Buffered, protected or capped returns over a set period",
  "Equity Hedged": "Shares with an options hedge, tail risk protection",
  "Commodities Focused":
    "One commodity or group: gold, silver, oil, gas, wheat, copper, carbon",
  "Commodities Broad Basket": "A broad basket of commodities",
  "Single Currency": "One currency against another",
  "Ultrashort Bond": "Bonds or bills under a year, floating rate notes",
  "Money Market-Taxable": "Overnight rates and money market: €STR, SOFR, SONIA",
  "Short-Term Bond": "USD or mixed bonds of one to five years",
  "Short Government": "US Treasuries of one to three years",
  "Intermediate Government":
    "US Treasuries of three to ten years, or all maturities",
  "Long Government": "US Treasuries over ten years",
  "Intermediate Core Bond":
    "The whole US investment grade bond market: US Aggregate",
  "Intermediate Core-Plus Bond": "Active core US bonds with some high yield",
  "Long-Term Bond": "Long bonds, corporate or mixed",
  "Corporate Bond": "Investment grade corporate bonds in USD or worldwide",
  "High Yield Bond":
    "High yield, junk or fallen angel corporate bonds in any currency",
  "Euro Government Bond":
    "Government bonds in EUR of any maturity: sovereign, Bunds, OATs, BTPs",
  "Euro Corporate Bond": "Investment grade corporate bonds in EUR",
  "Euro Aggregate Bond": "Mixed or covered investment grade bonds in EUR",
  "Sterling Bond": "Gilts and other bonds in GBP",
  "Swiss Franc Bond": "Bonds in CHF",
  "Global Bond-USD Hedged":
    "Bonds of the whole world hedged to a currency: Global Aggregate hedged",
  "Global Bond":
    "Bonds of the whole world, not hedged, or of one other country such as Japan",
  "Emerging Markets Bond": "Emerging market bonds in USD or EUR",
  "Emerging-Markets Local-Currency Bond":
    "Emerging market bonds in local currency, Chinese bonds",
  "Inflation-Protected Bond": "Inflation-linked bonds, TIPS",
  "Short-Term Inflation-Protected Bond":
    "Inflation-linked bonds up to five years",
  "Target Maturity":
    "Bonds that all mature in one named year: iBonds, BulletShares",
  "Multisector Bond": "Flexible income across bond sectors",
  "Nontraditional Bond": "Absolute return, hedged-rate or long-short bonds",
  "Bank Loan": "Senior and leveraged loans",
  "Securitized Bond - Focused":
    "CLOs, AT1-like tranches or one kind of securitised debt",
  "Securitized Bond - Diversified": "Mixed securitised debt",
  "Government Mortgage-Backed Bond": "Agency mortgage-backed bonds",
  "Preferred Stock": "Preferred shares, AT1 and CoCo bonds, hybrids",
  Convertibles: "Convertible bonds",
  "Muni National Short": "US municipal bonds, short",
  "Muni National Intermediate": "US municipal bonds, intermediate",
  "Muni National Long": "US municipal bonds, long",
  "High Yield Muni": "High yield US municipal bonds",
  "Muni Target Maturity": "US municipal bonds maturing in one named year",
  "Muni Single State Intermediate": "Municipal bonds of one US state",
  "Moderate Allocation": "A mix of shares and bonds",
  "Global Moderate Allocation":
    "A worldwide mix of shares and bonds, multi-asset portfolios",
  "Tactical Allocation":
    "A mix that is moved between assets or cash by a model",
  "Multi-Asset Overlay":
    "Stacked exposures: shares plus futures, gold or bonds",
  "Long-Short Equity": "Long some shares and short others",
  "Systematic Trend": "Managed futures and trend following",
  Multistrategy:
    "Hedge-fund-like mixes, merger arbitrage, macro, market neutral",
};
export const categoryNames = Object.keys(fundCategories);

/** Yahoo hands over Morningstar's abbreviations: `Trading--Inverse Debt`, `Diversified Emerging Mkts`. */
export const plainCategory = (name: string) =>
  name === "Trading--Miscellaneous"
    ? "Miscellaneous Trading"
    : name
        .replace(/^Trading--/, "")
        .replace(/\bMkts\b/, "Markets")
        .replace(/\bStk\b/, "Stock")
        .replace(/\bInterm\b/, "Intermediate");
