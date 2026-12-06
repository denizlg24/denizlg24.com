import type { JarvisDeviceContext } from "@repo/schemas";
import { z } from "zod";

export function batteryContext(
  status: Record<string, unknown>,
): JarvisDeviceContext["battery"] {
  const percent = status.battery;
  if (typeof percent !== "number" || percent < 0 || percent > 100) {
    return undefined;
  }
  return {
    level: percent / 100,
    charging:
      status.batteryState === "charging" || status.batteryState === "full",
  };
}

/** What the Music app is playing right now; undefined when nothing is. */
export function nowPlayingText(music: unknown): string | undefined {
  const parsed = z
    .object({
      status: z.string(),
      title: z.string().optional(),
      subtitle: z.string().optional(),
    })
    .safeParse(music);
  if (!parsed.success || parsed.data.status !== "playing") return undefined;
  const { title, subtitle } = parsed.data;
  if (!title) return undefined;
  return subtitle ? `${title} — ${subtitle}` : title;
}

const forecastSchema = z.object({
  place: z.string().optional(),
  units: z.string().optional(),
  current: z
    .object({
      temperature: z.number(),
      feelsLike: z.number().optional(),
      condition: z.string().optional(),
      wind: z.number().optional(),
    })
    .optional(),
  daily: z
    .array(
      z.object({
        high: z.number(),
        low: z.number(),
        condition: z.string().optional(),
        precipitationChance: z.number().optional(),
      }),
    )
    .optional(),
});

/** One line of Apple Weather, now and today; undefined when the forecast is not understood. */
export function weatherSummary(forecast: unknown): string | undefined {
  const parsed = forecastSchema.safeParse(forecast);
  if (!parsed.success) return undefined;
  const { place, units, current, daily } = parsed.data;
  const parts: string[] = [];
  if (current) {
    const feels =
      current.feelsLike !== undefined ? ` (feels ${current.feelsLike})` : "";
    const now = [current.condition, `${current.temperature}°${feels}`]
      .filter(Boolean)
      .join(", ");
    parts.push(`now ${now}`);
  }
  const today = daily?.[0];
  if (today) {
    const rain =
      today.precipitationChance !== undefined
        ? `, ${today.precipitationChance}% rain`
        : "";
    parts.push(`today ${today.low}–${today.high}°${rain}`);
  }
  if (parts.length === 0) return undefined;
  const head = place ? `${place}: ` : "";
  return `${head}${parts.join("; ")}${units ? ` (${units})` : ""}`;
}
