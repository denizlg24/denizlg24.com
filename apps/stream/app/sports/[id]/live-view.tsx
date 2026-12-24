"use client";

import type { LiveSource } from "@repo/schemas/stream/sports";
import { LivePlayer } from "@repo/stream-player";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";

export function LiveView({
  title,
  subtitle,
  poster,
  sources,
}: {
  title: string;
  subtitle: string;
  poster: string | null;
  sources: LiveSource[];
}) {
  const router = useRouter();
  // Links can carry a new token on every request; swapping one in while it
  // plays would restart the picture.
  const [streams] = useState(sources);
  const onBack = useCallback(() => {
    if (window.history.length > 1) router.back();
    else router.push("/sports");
  }, [router]);
  return (
    <div className="fixed inset-0 bg-black" data-nav-own="all">
      <LivePlayer
        sources={streams}
        title={title}
        subtitle={subtitle}
        backdropUrl={poster}
        onBack={onBack}
      />
    </div>
  );
}
