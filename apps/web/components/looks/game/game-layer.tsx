"use client";

import { Sparkles, Trophy } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { LookGate } from "@/components/look/look-controls";
import { cn } from "@/lib/utils";
import { pixelFrame } from "./game-panels";
import { ACHIEVEMENT_IDS, ACHIEVEMENTS, levelFor } from "./progress";
import {
  type Notice,
  onNotice,
  recordGameEvent,
  useProgress,
} from "./progress-store";
import { play } from "./sfx";

function Toasts() {
  const pathname = usePathname();
  const [notices, setNotices] = useState<Notice[]>([]);
  useEffect(
    () =>
      onNotice((notice) => {
        if (notice.kind === "achievement") play("achievement");
        if (notice.kind === "level") play("levelup");
        setNotices((list) => [...list.slice(-3), notice]);
        window.setTimeout(
          () =>
            setNotices((list) =>
              list.filter((entry) => entry.id !== notice.id),
            ),
          notice.kind === "xp" ? 1800 : 4200,
        );
      }),
    [],
  );
  return (
    <div
      aria-live="polite"
      className={cn(
        "pointer-events-none fixed right-4 z-50 flex flex-col items-end gap-2 sm:right-5",
        pathname === "/" ? "top-[19.5rem]" : "top-24",
      )}
    >
      {notices.map((notice) =>
        notice.kind === "xp" ? (
          <p
            key={notice.id}
            className="animate-in fade-in slide-in-from-top-2 font-pixel text-sm text-[#f6c445] [text-shadow:2px_2px_0_#0b1210]"
          >
            +{notice.xp} XP
          </p>
        ) : (
          <div
            key={notice.id}
            className={cn(
              "animate-in fade-in zoom-in-95 slide-in-from-top-4 flex items-center gap-3 px-4 py-2.5 text-[#f1e6c2]",
              pixelFrame,
              "border-[#f6c445]",
            )}
          >
            {notice.kind === "level" ? (
              <Sparkles className="size-6 text-[#f6c445]" aria-hidden />
            ) : (
              <Trophy className="size-6 text-[#f6c445]" aria-hidden />
            )}
            <div>
              <p className="font-pixel text-[11px] uppercase tracking-[0.16em] text-[#f0b860]">
                {notice.kind === "level" ? "Level up" : "Achievement unlocked"}
              </p>
              <p className="font-pixel text-lg leading-tight">
                {notice.kind === "level"
                  ? `You reached level ${notice.level}`
                  : notice.achievement
                    ? ACHIEVEMENTS[notice.achievement].title
                    : ""}
              </p>
            </div>
            {notice.kind === "achievement" ? (
              <span className="font-pixel text-sm tabular-nums text-[#f6c445]">
                +{notice.xp}
              </span>
            ) : null}
          </div>
        ),
      )}
    </div>
  );
}

function QuestChip() {
  const pathname = usePathname();
  const progress = useProgress();
  if (pathname === "/" || progress.xp === 0) return null;
  const { level } = levelFor(progress.xp);
  return (
    <Link
      href="/"
      className={cn(
        "fixed bottom-4 left-4 z-40 flex items-center gap-2 px-2.5 py-1.5 font-pixel text-xs text-[#f1e6c2] hover:text-[#f0b860]",
        pixelFrame,
      )}
    >
      <span className="text-[#f0b860]">Lv {level}</span>
      <span className="tabular-nums">
        <Trophy className="mr-1 inline size-3.5 text-[#f6c445]" aria-hidden />
        {progress.achievements.length}/{ACHIEVEMENT_IDS.length}
      </span>
      <span className="text-[#b0b896]">· back to the village</span>
    </Link>
  );
}

/** Site-wide gamification for the pixel look: achievement toasts and the way back to the game. */
export function GameLayer() {
  return (
    <LookGate look="pixel">
      <Toasts />
      <QuestChip />
    </LookGate>
  );
}

/** Reading a project or post page earns XP once, in the pixel look only. */
export function QuestBeacon({ path }: { path: string }) {
  return (
    <LookGate look="pixel">
      <BeaconEffect path={path} />
    </LookGate>
  );
}

function BeaconEffect({ path }: { path: string }) {
  useEffect(() => {
    const id = window.setTimeout(
      () => recordGameEvent({ kind: "page", path }),
      1500,
    );
    return () => window.clearTimeout(id);
  }, [path]);
  return null;
}
