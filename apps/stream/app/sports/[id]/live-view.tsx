"use client";

import type { LiveSource, SportsEvent } from "@repo/schemas/stream/sports";
import { LivePlayer } from "@repo/stream-player";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { hasScore, Scorecard } from "@/components/sports/scorecard";
import { RelayView } from "./relay-view";

export function LiveView({
  title,
  subtitle,
  poster,
  sources,
  relay,
  event,
}: {
  title: string;
  subtitle: string;
  poster: string | null;
  sources: LiveSource[];
  relay?: { event: string; iceServers: RTCIceServer[] };
  event: SportsEvent | null;
}) {
  const router = useRouter();
  // Links can carry a new token on every request; swapping one in while it
  // plays would restart the picture.
  const [streams] = useState(sources);
  const [relayConfig] = useState(relay);
  const [useProvider, setUseProvider] = useState(false);
  const onBack = useCallback(() => {
    if (window.history.length > 1) router.back();
    else router.push("/sports");
  }, [router]);
  return (
    <div className="fixed inset-0 bg-black" data-nav-own="all">
      {relayConfig && !useProvider ? (
        <RelayView
          event={relayConfig.event}
          iceServers={relay?.iceServers ?? relayConfig.iceServers}
          title={title}
          sources={streams}
          onBack={onBack}
          onFallback={() => setUseProvider(true)}
        />
      ) : (
        <LivePlayer
          sources={streams}
          title={title}
          subtitle={subtitle}
          backdropUrl={poster}
          onBack={onBack}
        />
      )}
      {event && hasScore(event) && (
        <details className="absolute right-4 bottom-24 z-30 max-w-[calc(100%-2rem)] rounded bg-ink/95 px-4 py-2 text-paper">
          <summary className="cursor-pointer font-semibold text-sm tabular-nums">
            Box score · {event.home?.score}–{event.away?.score}
            {event.scorecard?.status ? ` · ${event.scorecard.status}` : ""}
          </summary>
          <div className="mt-3 max-h-[45dvh] w-80 max-w-full overflow-auto">
            <Scorecard event={event} />
          </div>
        </details>
      )}
    </div>
  );
}
