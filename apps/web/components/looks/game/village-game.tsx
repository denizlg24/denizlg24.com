"use client";

import {
  Gift,
  HelpCircle,
  Map as MapIcon,
  Scroll,
  Trophy,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { setLook } from "@/components/look/use-look";
import { cn } from "@/lib/utils";
import { Engine } from "./engine";
import { GamePanel, pixelFrame } from "./game-panels";
import { ACHIEVEMENT_IDS, levelFor, type PlaceId } from "./progress";
import { getProgress, recordGameEvent, useProgress } from "./progress-store";
import {
  elfDialogue,
  foxDialogue,
  guideDialogue,
  reindeerDialogue,
  snowmanDialogue,
  treeDialogue,
} from "./script";
import { isMuted, play, setMuted } from "./sfx";
import type { Dialogue, GameData, PanelKind } from "./types";
import {
  buildWorld,
  type Interactable,
  MAP_H,
  MAP_W,
  MAX_PRESENTS,
  TILE,
} from "./world";

const BUILDING_PANELS: Record<string, PanelKind> = {
  cabin: { kind: "about" },
  workshop: { kind: "workshop" },
  library: { kind: "library" },
  "post-office": { kind: "post-office" },
  "clock-tower": { kind: "clock-tower" },
};

const MOVE_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "KeyW",
  "KeyA",
  "KeyS",
  "KeyD",
]);

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

function useTypewriter(text: string) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    setShown(0);
    if (!text) return;
    const id = window.setInterval(() => {
      setShown((n) => {
        if (n >= text.length) window.clearInterval(id);
        return Math.min(text.length, n + 1);
      });
    }, 22);
    return () => window.clearInterval(id);
  }, [text]);
  useEffect(() => {
    if (shown > 0 && shown < text.length && shown % 3 === 0) play("talk");
  }, [shown, text]);
  return {
    shown: text.slice(0, shown),
    done: shown >= text.length,
    finish: () => setShown(text.length),
  };
}

function DialogueBox({
  dialogue,
  line,
  onAdvance,
  onChoose,
}: {
  dialogue: Dialogue;
  line: number;
  onAdvance: (finish: () => void, done: boolean) => void;
  onChoose: (index: number) => void;
}) {
  const text = dialogue.lines[line] ?? "";
  const { shown, done, finish } = useTypewriter(text);
  const last = line >= dialogue.lines.length - 1;
  const showChoices =
    last && done && dialogue.choices && dialogue.choices.length > 0;
  const firstChoiceRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (showChoices) firstChoiceRef.current?.focus();
  }, [showChoices]);
  const advanceRef = useRef(() => onAdvance(finish, done));
  advanceRef.current = () => onAdvance(finish, done);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTyping(event.target)) return;
      if (showChoices) {
        const n = Number.parseInt(event.key, 10);
        if (n >= 1 && dialogue.choices && n <= dialogue.choices.length) {
          event.preventDefault();
          onChoose(n - 1);
        }
        return;
      }
      if (["Enter", "Space", "KeyE"].includes(event.code)) {
        event.preventDefault();
        advanceRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showChoices, dialogue.choices, onChoose]);

  return (
    <div
      className={cn(
        "pointer-events-auto w-full max-w-2xl px-5 py-4 text-[#f1e6c2]",
        pixelFrame,
      )}
    >
      <p className="font-pixel text-sm text-[#f0b860]">{dialogue.speaker}</p>
      <button
        type="button"
        onClick={() => onAdvance(finish, done)}
        className="mt-1 block min-h-[3.5rem] w-full text-left font-pixel text-base leading-snug sm:text-lg"
      >
        {shown}
        {done && !showChoices ? (
          <span className="ml-2 inline-block animate-bounce text-[#f0b860]">
            ▼
          </span>
        ) : null}
      </button>
      {showChoices ? (
        <ol className="mt-3 flex flex-wrap gap-2">
          {dialogue.choices?.map((choice, index) => (
            <li key={choice.label}>
              <button
                type="button"
                onClick={() => onChoose(index)}
                ref={index === 0 ? firstChoiceRef : undefined}
                className="border-2 border-[#f1e6c2]/60 px-3 py-1 font-pixel text-sm hover:bg-[#f1e6c2] hover:text-[#0f1a14] focus-visible:bg-[#f1e6c2] focus-visible:text-[#0f1a14] focus-visible:outline-none"
              >
                <span className="text-[#f0b860]">{index + 1}.</span>{" "}
                {choice.label}
              </button>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

function Joystick({ onMove }: { onMove: (x: number, y: number) => void }) {
  const [knob, setKnob] = useState({ x: 0, y: 0 });
  const origin = useRef<{ x: number; y: number; id: number } | null>(null);
  const radius = 44;
  const update = (clientX: number, clientY: number) => {
    if (!origin.current) return;
    let dx = clientX - origin.current.x;
    let dy = clientY - origin.current.y;
    const len = Math.hypot(dx, dy);
    if (len > radius) {
      dx = (dx / len) * radius;
      dy = (dy / len) * radius;
    }
    setKnob({ x: dx, y: dy });
    const dead = len < 8;
    onMove(dead ? 0 : dx / radius, dead ? 0 : dy / radius);
  };
  const end = () => {
    origin.current = null;
    setKnob({ x: 0, y: 0 });
    onMove(0, 0);
  };
  return (
    <div
      className="pointer-events-auto relative size-32 touch-none rounded-full border-2 border-[#f1e6c2]/40 bg-[#0f1a14]/50"
      onPointerDown={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        origin.current = {
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
          id: event.pointerId,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
        update(event.clientX, event.clientY);
      }}
      onPointerMove={(event) => update(event.clientX, event.clientY)}
      onPointerUp={end}
      onPointerCancel={end}
    >
      <span
        className="absolute top-1/2 left-1/2 size-12 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[#0b1210] bg-[#f1e6c2]/80"
        style={{
          transform: `translate(calc(-50% + ${knob.x}px), calc(-50% + ${knob.y}px))`,
        }}
      />
    </div>
  );
}

function TouchButton({
  label,
  onPress,
  className,
}: {
  label: string;
  onPress: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onPointerDown={(event) => {
        event.preventDefault();
        onPress();
      }}
      className={cn(
        "pointer-events-auto grid size-16 touch-none place-items-center rounded-full border-2 border-[#0b1210] font-pixel text-2xl text-[#131c16] shadow-[3px_3px_0_0_#0b1210] active:translate-y-0.5 active:shadow-none",
        className,
      )}
    >
      {label}
    </button>
  );
}

export function VillageGame({ data }: { data: GameData }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const minimapRef = useRef<HTMLCanvasElement>(null);
  const dotRef = useRef<HTMLSpanElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const visibleRef = useRef(true);

  const [started, setStarted] = useState(false);
  const [panel, setPanel] = useState<PanelKind | null>(null);
  const [dialogue, setDialogue] = useState<{
    dialogue: Dialogue;
    line: number;
  } | null>(null);
  const [prompt, setPrompt] = useState<Interactable | null>(null);
  const [muted, setMutedState] = useState(false);
  const [coarse, setCoarse] = useState(false);
  const [showMap, setShowMap] = useState(true);
  const progress = useProgress();

  const world = useMemo(
    () =>
      buildWorld({
        projectIds: data.projects.map((p) => p.id),
        timelineIds: data.timeline.map((t) => t.id),
      }),
    [data],
  );

  const blocked = !started || panel !== null || dialogue !== null;

  const openPanel = useCallback((next: PanelKind) => {
    setDialogue(null);
    setPanel(next);
    play("blip");
  }, []);

  const visit = useCallback((place: PlaceId) => {
    recordGameEvent({ kind: "place", place });
  }, []);

  const onInteract = useCallback(
    (item: Interactable) => {
      const target = item.target;
      const current = getProgress();
      switch (target.kind) {
        case "building":
          visit(target.place);
          openPanel(BUILDING_PANELS[target.building]);
          return;
        case "present": {
          const fresh = !current.presents.includes(target.projectId);
          if (fresh) {
            engineRef.current?.celebrateAt(item.id);
            play("open");
          }
          recordGameEvent({ kind: "present", projectId: target.projectId });
          openPanel({ kind: "project", projectId: target.projectId, fresh });
          return;
        }
        case "signpost":
          visit("trail");
          recordGameEvent({ kind: "signpost", id: target.timelineId });
          openPanel({ kind: "signpost", timelineId: target.timelineId });
          return;
        case "place":
          visit(target.place);
          openPanel({ kind: target.place });
          return;
        case "mailbox":
          visit("post-office");
          openPanel({ kind: "post-office" });
          return;
        case "big-tree":
          setDialogue({ dialogue: treeDialogue(current), line: 0 });
          return;
        case "snowman":
          setDialogue({ dialogue: snowmanDialogue(), line: 0 });
          return;
        case "npc": {
          const byNpc = {
            guide: () => guideDialogue(current, data),
            elf: () => elfDialogue(current, data),
            reindeer: () => reindeerDialogue(),
            fox: () => foxDialogue(current.flags.includes("fox-petted")),
          } as const;
          const next = byNpc[target.npc]();
          if (target.npc === "fox")
            recordGameEvent({ kind: "flag", flag: "fox-petted" });
          setDialogue({ dialogue: next, line: 0 });
          return;
        }
      }
    },
    [data, openPanel, visit],
  );

  const onInteractRef = useRef(onInteract);
  onInteractRef.current = onInteract;

  useEffect(() => {
    setMutedState(isMuted());
    setCoarse(window.matchMedia("(pointer: coarse)").matches);
    setShowMap(window.innerWidth >= 640);
  }, []);

  useEffect(() => {
    recordGameEvent({
      kind: "totals",
      presents: Math.min(data.projects.length, MAX_PRESENTS),
      signposts: data.timeline.length,
    });
  }, [data]);

  useEffect(() => {
    const canvasEl = canvasRef.current;
    if (!canvasEl) return;
    const engine = new Engine(canvasEl, world, {
      onPrompt: setPrompt,
      onInteract: (item) => onInteractRef.current(item),
      emit: (event) => recordGameEvent(event),
      sound: (name) => play(name),
      getProgress,
    });
    engineRef.current = engine;

    const onResize = () => engine.resize();
    const ro = new ResizeObserver(onResize);
    ro.observe(canvasEl);

    const io = new IntersectionObserver(
      ([entry]) => {
        visibleRef.current = entry.intersectionRatio > 0.4;
        if (entry.isIntersecting && !document.hidden) engine.start();
        else engine.stop();
        if (!visibleRef.current) engine.clearKeys();
      },
      { threshold: [0, 0.4, 1] },
    );
    io.observe(canvasEl);

    const onVisibility = () => {
      if (document.hidden) engine.stop();
      else if (visibleRef.current) engine.start();
    };
    document.addEventListener("visibilitychange", onVisibility);
    const onBlur = () => engine.clearKeys();
    window.addEventListener("blur", onBlur);

    const dot = window.setInterval(() => {
      const el = dotRef.current;
      if (!el) return;
      const { x, y } = engine.position;
      el.style.left = `${(x / (MAP_W * TILE)) * 100}%`;
      el.style.top = `${(y / (MAP_H * TILE)) * 100}%`;
    }, 120);

    return () => {
      engine.stop();
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onBlur);
      window.clearInterval(dot);
      engineRef.current = null;
    };
  }, [world]);

  useEffect(() => {
    engineRef.current?.setPaused(blocked);
  }, [blocked]);

  useEffect(() => {
    if (started && minimapRef.current)
      engineRef.current?.renderMinimap(minimapRef.current);
  }, [started]);

  const start = useCallback(() => {
    setStarted(true);
    play("levelup");
    rootRef.current?.focus({ preventScroll: true });
    const current = getProgress();
    if (current.achievements.length === 0) {
      setDialogue({ dialogue: guideDialogue(current, data), line: 0 });
    }
  }, [data]);

  const toggleMute = useCallback(() => {
    const next = !isMuted();
    setMuted(next);
    setMutedState(next);
  }, []);

  useEffect(() => {
    const onDown = (event: KeyboardEvent) => {
      if (isTyping(event.target) || !visibleRef.current) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (!started) {
        if (event.code === "Enter" || event.code === "Space") {
          event.preventDefault();
          start();
        }
        return;
      }
      if (panel) {
        if (event.code === "Escape") {
          event.preventDefault();
          setPanel(null);
        }
        return;
      }
      if (dialogue) {
        if (event.code === "Escape") setDialogue(null);
        return;
      }
      const engine = engineRef.current;
      if (!engine) return;
      if (MOVE_KEYS.has(event.code)) {
        event.preventDefault();
        engine.keyDown(event.code);
        return;
      }
      switch (event.code) {
        case "KeyE":
        case "Enter":
          event.preventDefault();
          engine.interact();
          return;
        case "Space":
        case "KeyF":
          event.preventDefault();
          if (!event.repeat) engine.throwSnowball();
          return;
        case "KeyQ":
          openPanel({ kind: "quests" });
          return;
        case "KeyH":
          openPanel({ kind: "help" });
          return;
        case "KeyM":
          toggleMute();
          return;
      }
    };
    const onUp = (event: KeyboardEvent) => engineRef.current?.keyUp(event.code);
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
    };
  }, [started, panel, dialogue, start, openPanel, toggleMute]);

  const advance = useCallback((finish: () => void, done: boolean) => {
    if (!done) {
      finish();
      return;
    }
    setDialogue((current) => {
      if (!current) return null;
      const next = current.line + 1;
      if (next < current.dialogue.lines.length)
        return { ...current, line: next };
      return current.dialogue.choices?.length ? current : null;
    });
  }, []);

  const choose = useCallback(
    (index: number) => {
      const choice = dialogue?.dialogue.choices?.[index];
      if (choice?.panel) openPanel(choice.panel);
      else setDialogue(null);
    },
    [dialogue, openPanel],
  );

  const { level, floor, next } = levelFor(progress.xp);
  const levelPct = Math.round(((progress.xp - floor) / (next - floor)) * 100);
  const totalPresents = Math.min(data.projects.length, MAX_PRESENTS);

  return (
    <section
      ref={rootRef}
      tabIndex={-1}
      aria-label="Lopes Hollow, a playable portfolio"
      className="relative isolate h-[100svh] min-h-[32rem] w-full overflow-hidden bg-[#0b1210] outline-none select-none"
    >
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full [image-rendering:pixelated]"
        aria-hidden
      />

      {started ? (
        <>
          <div className="pointer-events-none absolute top-24 left-3 z-10 flex flex-col gap-2 sm:left-5">
            <div
              className={cn(
                "pointer-events-auto w-44 px-3 py-2 text-[#f1e6c2] sm:w-56",
                pixelFrame,
              )}
            >
              <div className="flex items-baseline justify-between font-pixel">
                <span className="text-lg">Lv {level}</span>
                <span className="text-xs tabular-nums text-[#b0b896]">
                  {progress.xp} XP
                </span>
              </div>
              <div className="mt-1 h-2.5 w-full border border-[#f1e6c2]/60 bg-[#0b1210]">
                <div
                  className="h-full bg-[#f0b860] transition-[width] duration-500"
                  style={{ width: `${levelPct}%` }}
                />
              </div>
              <div className="mt-2 flex items-center justify-between font-pixel text-xs tabular-nums">
                <span
                  className="inline-flex items-center gap-1"
                  title="Presents unwrapped"
                >
                  <Gift className="size-3.5 text-[#e2423b]" aria-hidden />{" "}
                  {progress.presents.length}/{totalPresents}
                </span>
                <span
                  className="inline-flex items-center gap-1"
                  title="Signposts read"
                >
                  <Scroll className="size-3.5 text-[#f0b860]" aria-hidden />{" "}
                  {progress.signposts.length}/{data.timeline.length}
                </span>
                <button
                  type="button"
                  onClick={() => openPanel({ kind: "quests" })}
                  className="inline-flex items-center gap-1 hover:text-[#f0b860]"
                  title="Quest log (Q)"
                >
                  <Trophy className="size-3.5 text-[#f6c445]" aria-hidden />{" "}
                  {progress.achievements.length}/{ACHIEVEMENT_IDS.length}
                </button>
              </div>
            </div>
          </div>

          <div className="pointer-events-none absolute top-24 right-3 z-10 flex flex-col items-end gap-2 sm:right-5">
            <div className="pointer-events-auto flex gap-1.5">
              {[
                {
                  label: muted ? "Sound on (M)" : "Sound off (M)",
                  icon: muted ? VolumeX : Volume2,
                  onClick: toggleMute,
                },
                {
                  label: "Map",
                  icon: MapIcon,
                  onClick: () => setShowMap((v) => !v),
                },
                {
                  label: "Quest log (Q)",
                  icon: Trophy,
                  onClick: () => openPanel({ kind: "quests" }),
                },
                {
                  label: "Controls (H)",
                  icon: HelpCircle,
                  onClick: () => openPanel({ kind: "help" }),
                },
              ].map((button) => (
                <button
                  key={button.label}
                  type="button"
                  aria-label={button.label}
                  title={button.label}
                  onClick={button.onClick}
                  className={cn(
                    "grid size-8 place-items-center text-[#f1e6c2] hover:text-[#f0b860] sm:size-9",
                    pixelFrame,
                  )}
                >
                  <button.icon className="size-4" aria-hidden />
                </button>
              ))}
            </div>
            <div
              className={cn(
                "relative w-40 p-1 sm:w-48",
                pixelFrame,
                !showMap && "hidden",
              )}
            >
              <canvas
                ref={minimapRef}
                className="block h-auto w-full [image-rendering:pixelated]"
                aria-hidden
              />
              <span
                ref={dotRef}
                className="absolute size-1.5 -translate-x-1/2 -translate-y-1/2 animate-pulse bg-[#e2423b] ring-1 ring-[#f1e6c2]"
              />
            </div>
          </div>
        </>
      ) : null}

      {started && prompt && !blocked ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-28 z-10 flex justify-center px-4 sm:bottom-10">
          <p
            className={cn(
              "px-3 py-1.5 font-pixel text-sm text-[#f1e6c2]",
              pixelFrame,
            )}
          >
            <span className="mr-2 border border-[#f0b860] px-1 text-[#f0b860]">
              {coarse ? "A" : "E"}
            </span>
            {prompt.label}
          </p>
        </div>
      ) : null}

      {dialogue ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-6 z-20 flex justify-center px-4">
          <DialogueBox
            dialogue={dialogue.dialogue}
            line={dialogue.line}
            onAdvance={advance}
            onChoose={choose}
          />
        </div>
      ) : null}

      {panel ? (
        <div
          className="absolute inset-0 z-30 flex items-center justify-center bg-[#0b1210]/55 px-3 pt-20 pb-4"
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) setPanel(null);
          }}
        >
          <GamePanel
            panel={panel}
            data={data}
            progress={progress}
            onClose={() => setPanel(null)}
          />
        </div>
      ) : null}

      {started && coarse && !blocked ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex items-end justify-between px-5">
          <Joystick
            onMove={(x, y) => {
              if (engineRef.current) engineRef.current.touch = { x, y };
            }}
          />
          <div className="flex items-end gap-3">
            <TouchButton
              label="B"
              onPress={() => engineRef.current?.throwSnowball()}
              className="mb-8 bg-[#9fd2e6]"
            />
            <TouchButton
              label="A"
              onPress={() => engineRef.current?.interact()}
              className="bg-[#f0b860]"
            />
          </div>
        </div>
      ) : null}

      {!started ? (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-5 bg-[radial-gradient(ellipse_at_center,rgba(11,18,16,0.35),rgba(11,18,16,0.8))] px-4 pt-16 text-center">
          <p className="font-pixel text-sm uppercase tracking-[0.3em] text-[#f0b860] [text-shadow:2px_2px_0_#0b1210]">
            A winter&apos;s portfolio
          </p>
          <h1 className="font-pixel text-5xl text-[#f1e6c2] [text-shadow:-2px_0_0_#0b1612,2px_0_0_#0b1612,0_-2px_0_#0b1612,0_2px_0_#0b1612,4px_4px_0_#0b1612] sm:text-7xl md:text-8xl">
            Deniz Güneş
          </h1>
          <p className="max-w-xl font-pixel text-sm text-[#f1e6c2] [text-shadow:2px_2px_0_#0b1210] sm:text-lg">
            AI Engineer @ Pandora · Hardware/Software Co-Design · MSc @ DTU
          </p>
          <button
            type="button"
            onClick={start}
            className="mt-2 border-2 border-[#0b1210] bg-[#f0b860] px-6 py-2.5 font-pixel text-xl text-[#131c16] shadow-[4px_4px_0_0_#0b1210] transition-transform hover:-translate-y-0.5"
          >
            {progress.xp > 0 ? `Continue · Lv ${level}` : "Press start"}
          </button>
          <p className="font-pixel text-xs text-[#b0b896] [text-shadow:1px_1px_0_#0b1210]">
            {coarse
              ? "Tap to play"
              : "Enter to play · WASD to walk · E to interact · Space for snowballs"}
          </p>
          <button
            type="button"
            onClick={() => setLook("simple")}
            className="font-pixel text-xs text-[#b0b896] underline underline-offset-4 [text-shadow:1px_1px_0_#0b1210] hover:text-[#f1e6c2]"
          >
            Prefer a plain page? Switch to simplified
          </button>
          {progress.achievements.length > 0 ? (
            <p className="font-pixel text-xs text-[#f6c445] [text-shadow:1px_1px_0_#0b1210]">
              {progress.achievements.length}/{ACHIEVEMENT_IDS.length}{" "}
              achievements · {progress.presents.length}/{totalPresents} presents
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
