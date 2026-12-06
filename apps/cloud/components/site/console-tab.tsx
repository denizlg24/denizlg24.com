"use client";

import "@xterm/xterm/css/xterm.css";
import {
  type ExecServerFrame,
  execServerFrameSchema,
} from "@repo/schemas/cloud";
import {
  CONSOLE_SUBPROTOCOL,
  CONSOLE_TICKET_SUBPROTOCOL_PREFIX,
  type Resource,
} from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { FilterTabs } from "@repo/ui/toolbar";
import { cn } from "@repo/ui/utils";
import { FitAddon } from "@xterm/addon-fit";
import { type ITheme, Terminal } from "@xterm/xterm";
import { Check, Loader2, Plug, RotateCcw, Unplug, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useUrlState } from "@/components/console/use-url-state";
import {
  canRetry,
  closeReason,
  execSize,
  parseCommand,
  runtimeErrorMessage,
} from "@/lib/console/console-session";
import { shortSha } from "@/lib/console/feeds";
import { siteDeploymentsQuery, siteKey } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { mintConsoleTicket } from "@/lib/runtime";
import { DeploymentPicker } from "./deployment-picker";

const encoder = new TextEncoder();
const KEEPALIVE_MS = 25_000;

type ShellChoice = "default" | "sh" | "bash" | "custom";

const SHELL_COMMAND: Record<
  Exclude<ShellChoice, "custom">,
  string[] | undefined
> = {
  // Absent: the agent tries bash, then sh.
  default: undefined,
  sh: ["/bin/sh"],
  bash: ["/bin/bash"],
};

type Phase = "idle" | "starting" | "open" | "closed";

interface Session {
  containerId: string;
  deploymentId: string;
  command: string[] | null;
}

interface Ended {
  code: number | null;
  reason: string;
  exitCode: number | null;
  retry: boolean;
}

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
}

/** The terminal's colours from the theme's tokens, re-read on every theme flip. */
function hexRgb(hex: string): [number, number, number] | null {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!match) return null;
  return [
    Number.parseInt(match[1] ?? "0", 16),
    Number.parseInt(match[2] ?? "0", 16),
    Number.parseInt(match[3] ?? "0", 16),
  ];
}

/**
 * The opaque colour of `--surface` at `alpha` over `--background`: what the
 * log blocks paint, so the terminal sits on the same tone. xterm needs a
 * solid colour; a transparent theme renders black.
 */
function surfaceTone(alpha: number): string {
  const top = hexRgb(cssVar("--surface"));
  const bottom = hexRgb(cssVar("--background"));
  if (!top || !bottom) return cssVar("--background");
  const mix = top.map((value, index) =>
    Math.round(value * alpha + (bottom[index] ?? 0) * (1 - alpha)),
  );
  return `#${mix.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

function readTheme(): ITheme {
  const ansi = (index: number) => cssVar(`--ansi-${index}`);
  const dark = document.documentElement.classList.contains("dark");
  return {
    background: surfaceTone(dark ? 0.8 : 0.7),
    foreground: cssVar("--accent-strong"),
    cursor: cssVar("--accent-strong"),
    cursorAccent: cssVar("--background"),
    // `--accent` is a 6-digit hex in both themes; 0x73 is 45% alpha.
    selectionBackground: `${cssVar("--accent")}73`,
    black: ansi(0),
    red: ansi(1),
    green: ansi(2),
    yellow: ansi(3),
    blue: ansi(4),
    magenta: ansi(5),
    cyan: ansi(6),
    white: ansi(7),
    brightBlack: ansi(8),
    brightRed: ansi(9),
    brightGreen: ansi(10),
    brightYellow: ansi(11),
    brightBlue: ansi(12),
    brightMagenta: ansi(13),
    brightCyan: ansi(14),
    brightWhite: ansi(15),
  };
}

function monoFamily(): string {
  const geist = cssVar("--font-geist-mono");
  return `${geist ? `${geist}, ` : ""}ui-monospace, SFMono-Regular, Menlo, monospace`;
}

function StatusDot({ tone }: { tone: "good" | "busy" | "muted" | "critical" }) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        tone === "good" && "bg-status-good",
        tone === "busy" && "bg-status-warning motion-safe:animate-pulse",
        tone === "muted" && "bg-muted-foreground/50",
        tone === "critical" && "bg-status-critical",
      )}
    />
  );
}

/**
 * A shell inside the site's running container, over a single-use ticket per
 * connect. Bytes are the terminal's; text frames are JSON control (resize,
 * keepalive, ready/exit/error).
 */
export function SiteConsoleTab({ resource }: { resource: Resource }) {
  const url = useUrlState();
  const commandId = useId();
  const feed = useQuery(
    siteDeploymentsQuery,
    siteKey(resource.group, resource.name),
    { intervalMs: 30_000 },
  );
  const deployments = feed.data ?? [];
  const deploymentParam = url.get("deployment");
  const [shell, setShell] = useState<ShellChoice>("default");
  const [custom, setCustom] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [session, setSession] = useState<Session | null>(null);
  const [ended, setEnded] = useState<Ended | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const socket = useRef<WebSocket | null>(null);
  const generation = useRef(0);
  const exitCode = useRef<number | null>(null);
  const lastSize = useRef<{ cols: number; rows: number } | null>(null);

  const parsedCustom = shell === "custom" ? parseCommand(custom) : null;
  const command =
    shell === "custom"
      ? parsedCustom?.ok
        ? parsedCustom.argv
        : null
      : SHELL_COMMAND[shell];
  const commandValid = shell !== "custom" || (parsedCustom?.ok ?? false);

  const sendResize = useCallback(() => {
    const term = terminal.current;
    fit.current?.fit();
    if (!term) return;
    const size = execSize(term.cols, term.rows);
    const open = socket.current;
    if (!size || open?.readyState !== WebSocket.OPEN) return;
    if (
      lastSize.current?.cols === size.cols &&
      lastSize.current.rows === size.rows
    )
      return;
    lastSize.current = size;
    open.send(JSON.stringify({ t: "resize", ...size }));
  }, []);

  // The terminal lives for the tab, across connects; each connect resets it.
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let disposed = false;
    const cleanups: (() => void)[] = [];

    const start = async () => {
      await document.fonts.ready.catch(() => undefined);
      if (disposed) return;
      const term = new Terminal({
        cursorBlink: true,
        fontFamily: monoFamily(),
        fontSize: 12.5,
        lineHeight: 1.25,
        scrollback: 5_000,
        theme: readTheme(),
      });
      const addon = new FitAddon();
      term.loadAddon(addon);
      term.open(element);
      addon.fit();
      terminal.current = term;
      fit.current = addon;
      cleanups.push(() => {
        term.dispose();
        terminal.current = null;
        fit.current = null;
      });

      const send = (bytes: Uint8Array) => {
        const open = socket.current;
        if (open?.readyState === WebSocket.OPEN) open.send(bytes);
      };
      const data = term.onData((text) => send(encoder.encode(text)));
      const binary = term.onBinary((text) => {
        const bytes = new Uint8Array(text.length);
        for (let index = 0; index < text.length; index += 1) {
          bytes[index] = text.charCodeAt(index) & 0xff;
        }
        send(bytes);
      });
      let noticeTimer: ReturnType<typeof setTimeout> | null = null;
      const selection = term.onSelectionChange(() => {
        const text = term.getSelection();
        if (!text) return;
        navigator.clipboard
          .writeText(text)
          .then(() => {
            setNotice("Copied");
            if (noticeTimer !== null) clearTimeout(noticeTimer);
            noticeTimer = setTimeout(() => setNotice(null), 1_200);
          })
          .catch(() => undefined);
      });
      cleanups.push(
        () => data.dispose(),
        () => binary.dispose(),
        () => selection.dispose(),
        () => {
          if (noticeTimer !== null) clearTimeout(noticeTimer);
        },
      );

      let frame: number | null = null;
      const resize = new ResizeObserver(() => {
        if (frame !== null) return;
        frame = requestAnimationFrame(() => {
          frame = null;
          sendResize();
        });
      });
      resize.observe(element);
      cleanups.push(() => {
        resize.disconnect();
        if (frame !== null) cancelAnimationFrame(frame);
      });

      const themeWatch = new MutationObserver(() => {
        term.options.theme = readTheme();
      });
      themeWatch.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class"],
      });
      cleanups.push(() => themeWatch.disconnect());
    };
    void start();

    return () => {
      disposed = true;
      generation.current += 1;
      socket.current?.close(1000, "Left the page");
      socket.current = null;
      for (const cleanup of cleanups.reverse()) cleanup();
    };
  }, [sendResize]);

  const connect = async () => {
    const term = terminal.current;
    if (!term || !commandValid) return;
    const current = ++generation.current;
    socket.current?.close(1000, "Reconnecting");
    socket.current = null;
    setPhase("starting");
    setFailure(null);
    setEnded(null);
    setSession(null);
    exitCode.current = null;
    lastSize.current = null;
    fit.current?.fit();
    term.reset();
    const size = execSize(term.cols, term.rows);

    let ticket: Awaited<ReturnType<typeof mintConsoleTicket>>;
    try {
      ticket = await mintConsoleTicket(resource.id, {
        deploymentId: deploymentParam || undefined,
        command: command ?? undefined,
        ...(size ?? {}),
      });
    } catch (error) {
      if (generation.current !== current) return;
      setPhase("idle");
      setFailure(runtimeErrorMessage(error));
      return;
    }
    if (generation.current !== current) return;
    setSession({
      containerId: ticket.containerId,
      deploymentId: ticket.deploymentId,
      command: command ?? null,
    });
    lastSize.current = size;

    const ws = new WebSocket(ticket.wsUrl, [
      CONSOLE_SUBPROTOCOL,
      `${CONSOLE_TICKET_SUBPROTOCOL_PREFIX}${ticket.ticket}`,
    ]);
    ws.binaryType = "arraybuffer";
    socket.current = ws;
    let keepalive: ReturnType<typeof setInterval> | null = null;

    ws.onopen = () => {
      if (generation.current !== current) return;
      keepalive = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN)
          ws.send(JSON.stringify({ t: "ping" }));
      }, KEEPALIVE_MS);
      term.focus();
      sendResize();
    };
    ws.onmessage = (event: MessageEvent<ArrayBuffer | string>) => {
      if (generation.current !== current) return;
      if (typeof event.data !== "string") {
        term.write(new Uint8Array(event.data));
        return;
      }
      let frame: ExecServerFrame;
      try {
        frame = execServerFrameSchema.parse(JSON.parse(event.data));
      } catch {
        return;
      }
      if (frame.t === "ready") {
        setPhase("open");
      } else if (frame.t === "ping") {
        ws.send(JSON.stringify({ t: "pong" }));
      } else if (frame.t === "exit") {
        exitCode.current = frame.code;
      } else if (frame.t === "error") {
        setFailure(frame.message);
      }
    };
    ws.onclose = (event) => {
      if (keepalive !== null) clearInterval(keepalive);
      if (generation.current !== current) return;
      socket.current = null;
      setPhase("closed");
      const code = exitCode.current;
      setEnded({
        code: event.code,
        reason:
          code !== null
            ? `Exited ${code}`
            : event.reason === "Disconnected"
              ? "Disconnected"
              : closeReason(event.code, event.reason),
        exitCode: code,
        retry: canRetry(event.code),
      });
    };
  };

  const disconnect = () => {
    socket.current?.close(1000, "Disconnected");
  };

  const busy = phase === "starting";
  const live = phase === "open" || phase === "starting";
  const deploymentOfSession = session
    ? deployments.find((deployment) => deployment.id === session.deploymentId)
    : undefined;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2">
        {live ? (
          <>
            <span className="flex items-center gap-2 text-xs">
              <StatusDot tone={phase === "open" ? "good" : "busy"} />
              <span
                className={
                  phase === "open"
                    ? "text-accent-strong"
                    : "text-muted-foreground"
                }
              >
                {phase === "open" ? "Connected" : "Connecting"}
              </span>
            </span>
            {session ? (
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 font-mono text-[11px] text-muted-foreground">
                <span title={session.containerId}>
                  {session.containerId.slice(0, 12)}
                </span>
                <span aria-hidden className="text-border">
                  ·
                </span>
                <span>
                  {deploymentOfSession
                    ? shortSha(deploymentOfSession.gitSha)
                    : session.deploymentId.slice(0, 8)}
                </span>
                {session.command ? (
                  <>
                    <span aria-hidden className="text-border">
                      ·
                    </span>
                    <span className="truncate">
                      {session.command.join(" ")}
                    </span>
                  </>
                ) : null}
              </span>
            ) : null}
            {notice ? (
              <span
                role="status"
                className="flex items-center gap-1 text-[11px] text-status-good"
              >
                <Check className="size-3" />
                {notice}
              </span>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto"
              onClick={disconnect}
            >
              <Unplug />
              Disconnect
            </Button>
          </>
        ) : (
          <>
            {ended ? (
              <span className="flex items-center gap-2 text-xs">
                <StatusDot
                  tone={
                    ended.exitCode === 0 || ended.reason === "Disconnected"
                      ? "muted"
                      : "critical"
                  }
                />
                <span className="text-muted-foreground">
                  Disconnected
                  {ended.reason === "Disconnected" ? null : (
                    <>
                      <span aria-hidden className="text-border">
                        {" · "}
                      </span>
                      <span
                        className={
                          ended.retry
                            ? "text-foreground"
                            : "text-status-critical"
                        }
                      >
                        {ended.reason}
                      </span>
                    </>
                  )}
                </span>
              </span>
            ) : null}
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              Container
              <DeploymentPicker
                deployments={deployments}
                value={deploymentParam}
                onChange={(value) => url.set({ deployment: value })}
                label="Container"
              />
            </span>
            <FilterTabs<ShellChoice>
              value={shell}
              onChange={setShell}
              options={[
                { value: "default", label: "Default" },
                { value: "sh", label: "/bin/sh" },
                { value: "bash", label: "/bin/bash" },
                { value: "custom", label: "Custom" },
              ]}
            />
            {shell === "custom" ? (
              <span className="flex min-w-0 flex-1 basis-56 items-center gap-2">
                <label htmlFor={commandId} className="sr-only">
                  Command
                </label>
                <input
                  id={commandId}
                  value={custom}
                  onChange={(event) => setCustom(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && commandValid) void connect();
                  }}
                  placeholder="/bin/ash -l"
                  spellCheck={false}
                  autoComplete="off"
                  aria-invalid={custom !== "" && !commandValid}
                  aria-describedby={`${commandId}-hint`}
                  className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 font-mono text-xs text-accent-strong outline-none focus:border-ring/60 aria-invalid:border-status-critical/60"
                />
                <span
                  id={`${commandId}-hint`}
                  className={cn(
                    "flex shrink-0 items-center gap-1 text-[11px]",
                    commandValid ? "text-status-good" : "text-status-critical",
                  )}
                >
                  {custom === "" ? null : commandValid ? (
                    <>
                      <Check className="size-3" />
                      {parsedCustom?.ok
                        ? `${parsedCustom.argv.length} args`
                        : null}
                    </>
                  ) : (
                    <>
                      <X className="size-3" />
                      {parsedCustom && !parsedCustom.ok
                        ? parsedCustom.error
                        : null}
                    </>
                  )}
                </span>
              </span>
            ) : null}
            <Button
              size="sm"
              className="ml-auto"
              disabled={busy || !commandValid}
              onClick={() => void connect()}
            >
              {busy ? (
                <Loader2 className="animate-spin" />
              ) : ended ? (
                <RotateCcw />
              ) : (
                <Plug />
              )}
              {ended ? "Reconnect" : "Connect"}
            </Button>
          </>
        )}
      </div>
      {failure ? (
        <p role="alert" className="text-xs text-status-critical">
          {failure}
        </p>
      ) : null}
      <div
        className={cn(
          "relative h-[60vh] min-h-80 overflow-hidden rounded-sm bg-surface/70 p-2 pr-0 transition-opacity dark:bg-surface/80",
          phase === "closed" && "opacity-75",
        )}
      >
        <div ref={host} className="absolute inset-2 right-0" />
        {phase === "idle" ? (
          <p className="pointer-events-none absolute top-2.5 left-3 font-mono text-xs text-muted-foreground">
            Not connected
          </p>
        ) : null}
      </div>
    </div>
  );
}
