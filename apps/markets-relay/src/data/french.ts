import { inflateRawSync } from "node:zlib";
import { altFetch } from "./alt/http";
import { AltUnavailable } from "./alt/types";

const BASE = "https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/ftp";

export type FactorRow = {
  day: number;
  mkt: number;
  smb: number;
  hml: number;
  rmw: number;
  cma: number;
  mom: number;
  rf: number;
};

const malformed = () => new AltUnavailable("The factor archive is malformed.");

const dayOf = (stamp: string) =>
  Math.floor(
    Date.UTC(
      Number(stamp.slice(0, 4)),
      Number(stamp.slice(4, 6)) - 1,
      Number(stamp.slice(6, 8)),
    ) / 86_400_000,
  );

/** Reads the single file inside a zip using the central directory, which stays correct when local headers carry no sizes. */
function unzipFirst(buffer: Buffer): string {
  let eocd = -1;
  for (
    let i = buffer.length - 22;
    i >= Math.max(0, buffer.length - 65_557);
    i--
  )
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) throw malformed();
  const entry = buffer.readUInt32LE(eocd + 16);
  if (buffer.readUInt32LE(entry) !== 0x02014b50) throw malformed();
  const method = buffer.readUInt16LE(entry + 10);
  const compressed = buffer.readUInt32LE(entry + 20);
  const local = buffer.readUInt32LE(entry + 42);
  if (buffer.readUInt32LE(local) !== 0x04034b50) throw malformed();
  const start =
    local +
    30 +
    buffer.readUInt16LE(local + 26) +
    buffer.readUInt16LE(local + 28);
  const data = buffer.subarray(start, start + compressed);
  if (method === 0) return data.toString("utf8");
  if (method !== 8)
    throw new AltUnavailable(
      "The factor archive uses an unsupported compression.",
    );
  return inflateRawSync(data).toString("utf8");
}

function parseCsv(text: string) {
  const out = new Map<number, number[]>();
  for (const line of text.split(/\r?\n/)) {
    const cells = line.split(",").map((cell) => cell.trim());
    const stamp = cells[0] ?? "";
    if (!/^\d{8}$/.test(stamp)) continue;
    const values = cells.slice(1).map(Number);
    if (values.some((value) => !Number.isFinite(value) || value <= -99))
      continue;
    out.set(dayOf(stamp), values);
  }
  return out;
}

async function download(file: string) {
  const response = await altFetch(
    "Ken French data library",
    `${BASE}/${file}`,
    {
      timeoutMs: 30_000,
      headers: { "User-Agent": "Mozilla/5.0" },
    },
  );
  return unzipFirst(Buffer.from(await response.arrayBuffer()));
}

/** Daily Fama-French five factors plus momentum, as fractions, oldest first. */
export async function famaFrenchRows(): Promise<FactorRow[]> {
  const [five, momentum] = await Promise.all([
    download("F-F_Research_Data_5_Factors_2x3_daily_CSV.zip").then(parseCsv),
    download("F-F_Momentum_Factor_daily_CSV.zip").then(parseCsv),
  ]);
  const rows: FactorRow[] = [];
  for (const [day, values] of five) {
    const [mkt, smb, hml, rmw, cma, rf] = values;
    const mom = momentum.get(day)?.[0];
    if (
      mkt === undefined ||
      smb === undefined ||
      hml === undefined ||
      rmw === undefined ||
      cma === undefined ||
      rf === undefined ||
      mom === undefined
    )
      continue;
    rows.push({
      day,
      mkt: mkt / 100,
      smb: smb / 100,
      hml: hml / 100,
      rmw: rmw / 100,
      cma: cma / 100,
      mom: mom / 100,
      rf: rf / 100,
    });
  }
  rows.sort((a, b) => a.day - b.day);
  if (rows.length < 250)
    throw new AltUnavailable("The factor data could not be read.");
  return rows;
}
