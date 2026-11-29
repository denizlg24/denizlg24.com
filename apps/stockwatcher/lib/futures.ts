/** Futures contract months on Yahoo Finance (`CLF27.NYM`). Pure, client-safe. */

export const monthCodes = "FGHJKMNQUVXZ";

export type FuturesProduct = {
  root: string;
  name: string;
  sector: "Energy" | "Metals" | "Agriculture";
  exchange: "NYM" | "CMX" | "CBT" | "NYB" | "CME";
  /** Listed delivery months as month codes; liquid ones only where the exchange lists every month. */
  months: string;
  unit: string;
};

export const futuresProducts: FuturesProduct[] = [
  {
    root: "CL",
    name: "WTI crude",
    sector: "Energy",
    exchange: "NYM",
    months: monthCodes,
    unit: "USD/bbl",
  },
  {
    root: "BZ",
    name: "Brent crude",
    sector: "Energy",
    exchange: "NYM",
    months: monthCodes,
    unit: "USD/bbl",
  },
  {
    root: "NG",
    name: "Natural gas",
    sector: "Energy",
    exchange: "NYM",
    months: monthCodes,
    unit: "USD/MMBtu",
  },
  {
    root: "RB",
    name: "RBOB gasoline",
    sector: "Energy",
    exchange: "NYM",
    months: monthCodes,
    unit: "USD/gal",
  },
  {
    root: "HO",
    name: "Heating oil",
    sector: "Energy",
    exchange: "NYM",
    months: monthCodes,
    unit: "USD/gal",
  },
  {
    root: "GC",
    name: "Gold",
    sector: "Metals",
    exchange: "CMX",
    months: "GJMQVZ",
    unit: "USD/oz",
  },
  {
    root: "SI",
    name: "Silver",
    sector: "Metals",
    exchange: "CMX",
    months: "HKNUZ",
    unit: "USD/oz",
  },
  {
    root: "HG",
    name: "Copper",
    sector: "Metals",
    exchange: "CMX",
    months: "HKNUZ",
    unit: "USD/lb",
  },
  {
    root: "PL",
    name: "Platinum",
    sector: "Metals",
    exchange: "NYM",
    months: "FJNV",
    unit: "USD/oz",
  },
  {
    root: "PA",
    name: "Palladium",
    sector: "Metals",
    exchange: "NYM",
    months: "HMUZ",
    unit: "USD/oz",
  },
  {
    root: "ZC",
    name: "Corn",
    sector: "Agriculture",
    exchange: "CBT",
    months: "HKNUZ",
    unit: "USc/bu",
  },
  {
    root: "ZW",
    name: "Wheat",
    sector: "Agriculture",
    exchange: "CBT",
    months: "HKNUZ",
    unit: "USc/bu",
  },
  {
    root: "ZS",
    name: "Soybeans",
    sector: "Agriculture",
    exchange: "CBT",
    months: "FHKNQUX",
    unit: "USc/bu",
  },
  {
    root: "KC",
    name: "Coffee",
    sector: "Agriculture",
    exchange: "NYB",
    months: "HKNUZ",
    unit: "USc/lb",
  },
  {
    root: "SB",
    name: "Sugar No.11",
    sector: "Agriculture",
    exchange: "NYB",
    months: "HKNV",
    unit: "USc/lb",
  },
  {
    root: "CC",
    name: "Cocoa",
    sector: "Agriculture",
    exchange: "NYB",
    months: "HKNUZ",
    unit: "USD/t",
  },
  {
    root: "CT",
    name: "Cotton",
    sector: "Agriculture",
    exchange: "NYB",
    months: "HKNZ",
    unit: "USc/lb",
  },
  {
    root: "LE",
    name: "Live cattle",
    sector: "Agriculture",
    exchange: "CME",
    months: "GJMQVZ",
    unit: "USc/lb",
  },
  {
    root: "HE",
    name: "Lean hogs",
    sector: "Agriculture",
    exchange: "CME",
    months: "GJKMNQVZ",
    unit: "USc/lb",
  },
];

export type Contract = {
  symbol: string;
  /** First day of the delivery month, `YYYY-MM`. */
  month: string;
  label: string;
};

const monthNames = new Intl.DateTimeFormat("en-GB", {
  month: "short",
  year: "2-digit",
  timeZone: "UTC",
});

/**
 * The next `count` listed contracts from the current month on. The front
 * entries may already have expired; callers drop symbols without a quote.
 */
export function contracts(
  product: FuturesProduct,
  count: number,
  now = new Date(),
): Contract[] {
  const out: Contract[] = [];
  let year = now.getUTCFullYear();
  let month = now.getUTCMonth();
  while (out.length < count && year < now.getUTCFullYear() + 6) {
    const code = monthCodes[month];
    if (product.months.includes(code)) {
      const date = new Date(Date.UTC(year, month, 1));
      out.push({
        symbol: `${product.root}${code}${String(year % 100).padStart(2, "0")}.${product.exchange}`,
        month: date.toISOString().slice(0, 7),
        label: monthNames.format(date),
      });
    }
    month += 1;
    if (month === 12) {
      month = 0;
      year += 1;
    }
  }
  return out;
}

const monthIndex = (month: string) =>
  Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;

/**
 * Annualised roll yield between two contracts: positive in backwardation
 * (a long position rolls into a cheaper contract), negative in contango.
 */
export function rollYield(
  near: { month: string; price: number },
  far: { month: string; price: number },
) {
  const months = monthIndex(far.month) - monthIndex(near.month);
  if (months <= 0 || near.price <= 0 || far.price <= 0) return null;
  return (near.price / far.price - 1) * (12 / months);
}
