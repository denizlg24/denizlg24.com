"use server";

import { sportsWatch } from "@/lib/sports";
import {
  sportsRelayEnabled,
  startSportsRelay,
  stopSportsRelay,
} from "@/lib/sports/relay";
import { requireMemberSession } from "@/lib/viewer";

export async function openSportsRelay(
  event: string,
  sourceId: string,
  offer: string,
) {
  if (!sportsRelayEnabled()) return null;
  const { subject } = await requireMemberSession("/sports");
  if (
    typeof event !== "string" ||
    event.length > 200 ||
    typeof sourceId !== "string" ||
    sourceId.length > 200 ||
    typeof offer !== "string" ||
    !offer.startsWith("v=0\r\n") ||
    offer.length > 24_000
  )
    return null;

  const watch = await sportsWatch(event, "relay");
  const source = watch?.streams.find(({ id }) => id === sourceId);
  return source ? startSportsRelay(subject, source.url, offer) : null;
}

export async function closeSportsRelay(id: string) {
  if (!sportsRelayEnabled()) return;
  const { subject } = await requireMemberSession("/sports");
  await stopSportsRelay(subject, id);
}
