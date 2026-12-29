/**
 * One name per fund house. Yahoo, Deutsche Börse and the funds' own names spell
 * them differently, and both regions share one filter. A pattern is matched
 * against the published issuer, and against the fund's name when there is none.
 */
const houses: readonly (readonly [RegExp, string])[] = [
  [/\bspdr\b|state street/i, "State Street SPDR"],
  [/\bishares|\bishs?\b/i, "iShares"],
  [/j\.? ?p\.? ?morgan|\bjpm\b/i, "JPMorgan"],
  [/amundi|\blyxor\b/i, "Amundi"],
  [/xtrackers/i, "Xtrackers"],
  [/easyetf|bnp paribas/i, "BNP Paribas"],
  [/\bubs\b/i, "UBS"],
  [/invesco/i, "Invesco"],
  [/vanguard/i, "Vanguard"],
  [/wisdomtree/i, "WisdomTree"],
  [/leverage shares|\blevshares\b/i, "Leverage Shares"],
  [/graniteshares/i, "GraniteShares"],
  [/incomeshares/i, "IncomeShares"],
  [/\bl&g\b|legal & general/i, "L&G"],
  [/\bhsbc\b/i, "HSBC"],
  [/\bdeka\b/i, "Deka"],
  [/global x\b/i, "Global X"],
  [/vaneck/i, "VanEck"],
  [/franklin/i, "Franklin Templeton"],
  [/fidelity/i, "Fidelity"],
  [/first trust|\bft vest\b/i, "First Trust"],
  [/\bossiam\b/i, "Ossiam"],
  [/\bpimco\b/i, "PIMCO"],
  [/goldman sachs/i, "Goldman Sachs"],
  [/\bark\b/i, "ARK"],
  [/21shares/i, "21Shares"],
  [/coinshares/i, "CoinShares"],
  [/\bbitwise\b/i, "Bitwise"],
  [/janus henderson/i, "Janus Henderson"],
  [/kraneshares/i, "KraneShares"],
  [/dimensional/i, "Dimensional"],
  [/avantis/i, "Avantis"],
  [/columbia threadneedle/i, "Columbia Threadneedle"],
  [/\babrdn\b|aberdeen/i, "abrdn"],
  [/alliancebernstein/i, "AllianceBernstein"],
  [/swisscanto|\bzkb\b/i, "Swisscanto"],
  [/raiffeisen/i, "Raiffeisen"],
  [/\bfineco\b/i, "Fineco"],
  [/hanetf/i, "HANetf"],
  [/yieldmax/i, "YieldMax"],
  [/proshares/i, "ProShares"],
  [/direxion/i, "Direxion"],
  [/innovator/i, "Innovator"],
  [/allianzim/i, "AllianzIM"],
  [/roundhill/i, "Roundhill"],
  [/defiance/i, "Defiance"],
  [/\brex\b/i, "REX"],
  [/\baptus\b/i, "Aptus"],
  [/\bf\/m\b/i, "F/m"],
];

const suffix =
  /[\s,]+(?:inc\.?|llc|l\.?p\.?|ltd\.?|plc|etfs?|etf trust|funds?)$/i;

export function issuerOf(
  published: string | null | undefined,
  name: string,
): string | null {
  const house = houses.find(([pattern]) => pattern.test(published || name));
  if (house) return house[1];
  if (!published) return null;
  let short = published.trim();
  while (suffix.test(short)) short = short.replace(suffix, "");
  return short || published;
}
