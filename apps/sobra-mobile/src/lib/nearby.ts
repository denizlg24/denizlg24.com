import { z } from "zod";

const point = z.object({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
});
const places = z.object({
  elements: z.array(
    z.object({
      tags: z
        .object({ name: z.string().optional(), brand: z.string().optional() })
        .optional(),
      center: point.optional(),
      lat: z.number().optional(),
      lon: z.number().optional(),
    }),
  ),
});
const words = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
const generic = new Set([
  "shop",
  "store",
  "supermarket",
  "market",
  "restaurant",
  "cafe",
  "coffee",
  "food",
  "compra",
  "payment",
  "card",
  "pharmacy",
  "bakery",
  "farmacia",
  "unknown",
  "green",
  "central",
  "centro",
  "lisboa",
  "porto",
  "express",
  "local",
  "city",
  "shopping",
  "online",
  "outlet",
  "loja",
  "santa",
  "saint",
  "hotel",
  "pizza",
  "supermercado",
  "restaurante",
  "pastelaria",
]);
// Frequent merchants come first. Index names once, even in a dense city.
function lookup(merchants: string[]) {
  const tokens = new Map<string, string>();
  const phrases = new Map<string, string>();
  for (const merchant of merchants) {
    const parts = words(merchant);
    for (const word of parts) {
      if (
        word.length >= 4 &&
        /[a-z]/.test(word) &&
        !generic.has(word) &&
        !tokens.has(word)
      )
        tokens.set(word, merchant);
    }
    for (let i = 0; i < parts.length; i++) {
      for (let j = i + 2; j <= Math.min(parts.length, i + 4); j++) {
        const phrase = parts.slice(i, j).join(" ");
        if (phrase.length >= 6 && !phrases.has(phrase))
          phrases.set(phrase, merchant);
      }
    }
  }
  return (place: string) => {
    const name = words(place);
    return (
      phrases.get(name.join(" ")) ??
      (name.length === 1 && name[0] ? tokens.get(name[0]) : undefined)
    );
  };
}
export function matches(merchant: string, place: string) {
  return Boolean(lookup([merchant])(place));
}
export type Center = { latitude: number; longitude: number };
export function nearby(data: unknown, center: Center, merchants: string[]) {
  const match = lookup(merchants);
  const scale = Math.cos((center.latitude * Math.PI) / 180);
  const results = places.parse(data).elements.flatMap((place) => {
    const pos = point.safeParse(place.center ?? place);
    if (!pos.success || !place.tags?.name) return [];
    const { name, brand } = place.tags;
    const merchant = (brand ? match(brand) : undefined) ?? match(name);
    if (!merchant) return [];
    const { lat, lon } = pos.data;
    const distance =
      111000 *
      Math.hypot(lat - center.latitude, (lon - center.longitude) * scale);
    return distance > 1800
      ? []
      : [{ latitude: lat, longitude: lon, merchant, distance }];
  });
  return results.sort((a, b) => a.distance - b.distance).slice(0, 19);
}

export async function discover(center: Center, merchants: string[]) {
  // Only a rounded area goes to Overpass. Merchant names stay on this device.
  const area = `(around:2600,${center.latitude.toFixed(2)},${center.longitude.toFixed(2)})`;
  const query = `[out:json][timeout:12];(nwr["shop"]["name"]${area};nwr["amenity"~"^(cafe|restaurant|fast_food|pharmacy|fuel)$"]["name"]${area};);out body center;`;
  const response = await fetch("https://overpass-api.de/api/interpreter", {
    method: "POST",
    headers: {
      "User-Agent": "Sobra/0.2 (https://sobra.denizlg24.com)",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: `data=${encodeURIComponent(query)}`,
    signal: AbortSignal.timeout(16000),
  });
  if (!response.ok) throw new Error("map");
  return nearby(await response.json(), center, merchants);
}
