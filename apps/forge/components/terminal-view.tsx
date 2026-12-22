"use client";

import "@xterm/xterm/css/xterm.css";
import {
  type TerminalServerControlFrame,
  terminalServerControlFrameSchema,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { FitAddon } from "@xterm/addon-fit";
import { type ITheme, Terminal } from "@xterm/xterm";
import { RotateCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, apiWsUrl, errorMessage } from "@/lib/api";

const encoder = new TextEncoder();

const FONT_FAMILY =
  '"FiraCode Nerd Font Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
// xterm measures the cell once, from whatever face is resident when it is
// built; fitting against a fallback leaves the last row (tmux's status bar)
// clipped once the real face swaps in.
const FONT_FACES = [`400 13px ${FONT_FAMILY}`, `700 13px ${FONT_FAMILY}`];

type ConnectionState = "connecting" | "connected" | "closed";

function token(style: CSSStyleDeclaration, name: string): string {
  return style.getPropertyValue(name).trim();
}

/** The terminal palette from the design tokens of whichever theme is on. */
function themeFromTokens(): ITheme {
  const style = getComputedStyle(document.documentElement);
  const dark = document.documentElement.classList.contains("dark");
  const background = token(style, "--background");
  const strong = token(style, "--accent-strong");
  const muted = token(style, "--muted-foreground");
  const critical = token(style, "--status-critical");
  const good = token(style, "--status-good");
  // Amber on the light page is unreadable as text; the brass chart tone holds.
  const yellow = dark
    ? token(style, "--status-warning")
    : token(style, "--chart-6");
  const blue = token(style, "--status-info");
  const magenta = token(style, "--status-serious");
  const cyan = token(style, "--chart-4");
  return {
    background,
    foreground: strong,
    cursor: strong,
    cursorAccent: background,
    selectionBackground: token(style, "--muted"),
    selectionForeground: strong,
    black: dark ? token(style, "--surface") : strong,
    red: critical,
    green: good,
    yellow,
    blue,
    magenta,
    cyan,
    white: muted,
    brightBlack: token(style, "--foreground"),
    brightRed: critical,
    brightGreen: good,
    brightYellow: yellow,
    brightBlue: blue,
    brightMagenta: magenta,
    brightCyan: cyan,
    brightWhite: strong,
  };
}

/**
 * One terminal session over the API's ticketed websocket. `sessionId` null
 * mints a new tmux session; the id the API answers with is reported through
 * `onSession` so the caller can show it as a tab.
 */
export function TerminalView({
  sessionId,
  onSession,
  onConnected,
}: {
  sessionId: string | null;
  onSession: (sessionId: string) => void;
  /** The socket is attached, so the session now exists on the host. */
  onConnected?: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const attachedRef = useRef<string | null>(null);
  const generationRef = useRef(0);
  // The socket can deliver before the Terminal exists (it waits on fonts).
  const pendingRef = useRef<Uint8Array[]>([]);
  const reportRef = useRef(onSession);
  const connectedRef = useRef(onConnected);
  const [state, setState] = useState<ConnectionState>("connecting");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    reportRef.current = onSession;
    connectedRef.current = onConnected;
  });

  const sendResize = useCallback(() => {
    const terminal = terminalRef.current;
    const socket = socketRef.current;
    fitRef.current?.fit();
    if (terminal && socket?.readyState === WebSocket.OPEN) {
      socket.send(
        JSON.stringify({
          t: "resize",
          cols: terminal.cols,
          rows: terminal.rows,
        }),
      );
    }
  }, []);

  const connect = useCallback(
    async (target: string | null) => {
      const generation = ++generationRef.current;
      socketRef.current?.close();
      setState("connecting");
      setError(null);
      let ticket: { ticket: string; sessionId: string };
      try {
        ticket = await api.terminal.ticket(target ?? undefined);
      } catch (cause) {
        if (generationRef.current === generation) {
          setState("closed");
          setError(errorMessage(cause));
        }
        return;
      }
      if (generationRef.current !== generation) return;
      if (attachedRef.current !== ticket.sessionId)
        terminalRef.current?.reset();
      attachedRef.current = ticket.sessionId;
      reportRef.current(ticket.sessionId);

      const socket = new WebSocket(
        apiWsUrl(
          `/api/ops/terminal/ws?ticket=${encodeURIComponent(ticket.ticket)}`,
        ),
      );
      socket.binaryType = "arraybuffer";
      socketRef.current = socket;
      socket.onopen = () => {
        if (generationRef.current !== generation) return;
        setState("connected");
        connectedRef.current?.();
        terminalRef.current?.focus();
        sendResize();
      };
      socket.onmessage = (event: MessageEvent<ArrayBuffer | string>) => {
        if (typeof event.data === "string") {
          let frame: TerminalServerControlFrame;
          try {
            frame = terminalServerControlFrameSchema.parse(
              JSON.parse(event.data),
            );
          } catch {
            return;
          }
          if (frame.t === "ping") socket.send(JSON.stringify({ t: "pong" }));
          return;
        }
        const bytes = new Uint8Array(event.data);
        if (terminalRef.current) terminalRef.current.write(bytes);
        else pendingRef.current.push(bytes);
      };
      socket.onclose = () => {
        if (generationRef.current === generation) setState("closed");
      };
      socket.onerror = () => {
        if (generationRef.current === generation) {
          setError("Connection error");
        }
      };
    },
    [sendResize],
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let disposed = false;
    const disposers: Array<() => void> = [];

    const start = async () => {
      await Promise.all(
        FONT_FACES.map((face) => document.fonts.load(face)),
      ).catch(() => undefined);
      if (disposed) return;
      const terminal = new Terminal({
        cursorBlink: true,
        fontSize: 13,
        fontFamily: FONT_FAMILY,
        lineHeight: 1.15,
        scrollback: 5_000,
        theme: themeFromTokens(),
      });
      const fit = new FitAddon();
      terminal.loadAddon(fit);
      terminal.open(container);
      terminalRef.current = terminal;
      fitRef.current = fit;
      for (const chunk of pendingRef.current) terminal.write(chunk);
      pendingRef.current = [];
      disposers.push(() => {
        terminal.dispose();
        terminalRef.current = null;
        fitRef.current = null;
      });

      const data = terminal.onData((input) => {
        const socket = socketRef.current;
        if (socket?.readyState === WebSocket.OPEN) {
          socket.send(encoder.encode(input));
        }
      });
      const binary = terminal.onBinary((input) => {
        const socket = socketRef.current;
        if (socket?.readyState !== WebSocket.OPEN) return;
        const bytes = new Uint8Array(input.length);
        for (let index = 0; index < input.length; index++) {
          bytes[index] = input.charCodeAt(index) & 0xff;
        }
        socket.send(bytes);
      });
      disposers.push(
        () => data.dispose(),
        () => binary.dispose(),
      );

      const resize = new ResizeObserver(() => sendResize());
      resize.observe(container);
      disposers.push(() => resize.disconnect());

      const themes = new MutationObserver(() => {
        terminal.options.theme = themeFromTokens();
      });
      themes.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class"],
      });
      disposers.push(() => themes.disconnect());

      sendResize();
      terminal.focus();
    };
    void start();

    return () => {
      disposed = true;
      generationRef.current++;
      pendingRef.current = [];
      for (const dispose of disposers) dispose();
      socketRef.current?.close();
      socketRef.current = null;
    };
  }, [sendResize]);

  useEffect(() => {
    const socket = socketRef.current;
    const attached =
      sessionId !== null &&
      attachedRef.current === sessionId &&
      socket !== null &&
      socket.readyState <= WebSocket.OPEN;
    if (attached) return;
    void connect(sessionId);
  }, [sessionId, connect]);

  return (
    <div className="relative min-h-80 flex-1 overflow-hidden bg-background">
      <div ref={containerRef} className="absolute inset-0 py-2 pl-3" />
      {state !== "connected" ? (
        <div
          role="status"
          className="absolute inset-x-0 top-0 z-10 flex items-center gap-3 border-b bg-background/95 px-3 py-1.5 text-xs backdrop-blur-sm"
        >
          <span className="text-muted-foreground">
            {state === "connecting" ? "Connecting…" : "Disconnected"}
          </span>
          {error ? (
            <span className="truncate font-mono text-[11px] text-status-critical">
              {error}
            </span>
          ) : null}
          {state === "closed" ? (
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto"
              onClick={() => void connect(sessionId ?? attachedRef.current)}
            >
              <RotateCw />
              Reconnect
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
