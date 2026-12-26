"use client";

import { useEffect, useRef, useState } from "react";
import { useSearch } from "@/components/market-widgets";
import { useIbkr } from "@/components/options/trades-access";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  type Command,
  functionKeys,
  ibkrFunctions,
  liveMarketsEntry,
  monitorFunctions,
  parseCommand,
  securityFunctions,
  shortcuts,
  suggestFunctions,
  workspaceFunctions,
} from "@/lib/terminal";

type Suggestion = {
  value: string;
  complete: string;
  code: string;
  label: string;
  detail: string;
  group: string;
};
const HISTORY_KEY = "stockwatcher.command-history";
export const openCommandEvent = "stockwatcher:command";

/** Opens the command line from anywhere, optionally seeded with text. */
export function openCommandLine(seed = "") {
  window.dispatchEvent(new CustomEvent(openCommandEvent, { detail: seed }));
}

function readHistory(): string[] {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(HISTORY_KEY) ?? "[]",
    );
    return Array.isArray(parsed)
      ? parsed
          .filter((item): item is string => typeof item === "string")
          .slice(0, 50)
      : [];
  } catch {
    return [];
  }
}

const quickJumps = ["PORT", "PRSK", "MOST", "TOP", "EVTS", "EQS"];
const seedKey = /^[a-z0-9^]$/i;

function typingIn(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) ||
      Boolean(
        target.closest('[role="menu"], [role="listbox"], [role="combobox"]'),
      ))
  );
}

const modalOpen = () =>
  Boolean(
    document.querySelector(
      '[role="dialog"][aria-modal="true"], [role="alertdialog"]',
    ),
  );

function idleSuggestions(
  current: string | undefined,
  ibkr: boolean,
): Suggestion[] {
  const recent = readHistory()
    .slice(0, 4)
    .map((entry) => {
      const words = entry.split(/\s+/);
      const last = words.at(-1) ?? "";
      const match = suggestFunctions(last, 1, ibkr)[0];
      const named = match?.code === last ? match : undefined;
      return {
        value: entry,
        complete: `${entry} `,
        code: entry,
        label: named?.label ?? "",
        detail: named?.detail ?? "",
        group: "Recent",
      };
    });
  const own = current
    ? securityFunctions.slice(0, 8).map((item, index) => ({
        value: `${current} ${item.code}`,
        complete: `${current} ${item.code} `,
        code: item.code,
        label: item.label,
        detail: `${index + 1} · ${item.detail}`,
        group: current,
      }))
    : [];
  const jumps = quickJumps.flatMap((code) => {
    const found = suggestFunctions(code, 1)[0];
    return found
      ? [
          {
            value: found.code,
            complete: `${found.code} `,
            code: found.code,
            label: found.label,
            detail: found.detail,
            group: "Jump to",
          },
        ]
      : [];
  });
  return [...recent, ...own, ...jumps];
}

export function CommandLine({
  current,
  onCommand,
}: {
  current?: string;
  onCommand: (command: Command) => void;
}) {
  const ibkr = useIbkr();
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  // The selection is the entry itself, not its index: results that arrive
  // later reorder the list, and the highlight must not jump to another command.
  const [selected, setSelected] = useState<string | null>(null);
  const [debounced, setDebounced] = useState("");
  const [recall, setRecall] = useState(-1);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(text.trim()), 160);
    return () => clearTimeout(timer);
  }, [text]);
  const words = text.trim().split(/\s+/).filter(Boolean);
  const searching = words.length === 1 && debounced.length >= 2;
  const { data } = useSearch(debounced, searching);

  useEffect(() => {
    function summon(seed: string) {
      setText(seed.toUpperCase());
      setActive(-1);
      setRecall(-1);
      setOpen(true);
      input.current?.focus();
    }
    function keys(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return;
      const target = event.target;
      if ((event.metaKey || event.ctrlKey) && !event.altKey) {
        if (event.key.toLowerCase() === "k") {
          event.preventDefault();
          summon("");
        }
        return;
      }
      if (typingIn(target) || event.altKey || modalOpen()) return;
      if (event.metaKey || event.ctrlKey) return;
      if (event.key === "/") {
        event.preventDefault();
        summon("");
      } else if (!event.shiftKey && seedKey.test(event.key)) {
        event.preventDefault();
        summon(event.key);
      }
    }
    const external = (event: Event) =>
      summon(
        event instanceof CustomEvent && typeof event.detail === "string"
          ? event.detail
          : "",
      );
    window.addEventListener("keydown", keys);
    window.addEventListener(openCommandEvent, external);
    return () => {
      window.removeEventListener("keydown", keys);
      window.removeEventListener(openCommandEvent, external);
    };
  }, []);

  const lead =
    words.length === 1 && /\s$/.test(text)
      ? parseCommand(words[0], undefined, ibkr)
      : null;
  const tickerContext = lead?.kind === "security" ? lead.ticker : undefined;
  const functionHints: Suggestion[] = (
    tickerContext
      ? securityFunctions.map((item) => ({
          ...item,
          scope: "security" as const,
        }))
      : suggestFunctions(text, 7, ibkr)
  ).map((item) => {
    const prefix = tickerContext
      ? `${tickerContext} `
      : words.length > 1
        ? `${words.slice(0, -1).join(" ")} `
        : "";
    const ticker =
      item.scope === "security" && !prefix && current ? `${current} ` : prefix;
    // Only security functions follow a ticker; monitors put the function
    // first (CORR AAPL MSFT) and workspace commands stand alone.
    const value =
      item.scope === "security"
        ? `${ticker}${item.code}`
        : item.scope === "monitor" && prefix.trim()
          ? `${item.code} ${prefix.trim()}`
          : item.code;
    return {
      value,
      complete: `${value} `,
      code: item.code,
      label: item.label,
      detail: item.detail,
      group:
        item.scope === "security"
          ? ticker.trim() || "Security"
          : item.scope === "monitor"
            ? "Monitors"
            : "Workspace",
    };
  });
  const symbolHints: Suggestion[] = searching
    ? (data?.instruments ?? []).slice(0, 6).map((item) => ({
        value: `${item.symbol} GP`,
        complete: `${item.symbol} `,
        code: item.symbol,
        label: item.name,
        detail: [item.exchange, item.type].filter(Boolean).join(" · "),
        group: "Securities",
      }))
    : [];
  const typed = text.trim().length > 0;
  const suggestions = typed
    ? [
        ...functionHints.slice(
          0,
          tickerContext ? 12 : symbolHints.length ? 5 : 10,
        ),
        ...symbolHints,
      ].slice(0, 12)
    : idleSuggestions(current, ibkr);

  function close() {
    setText("");
    setOpen(false);
    setActive(-1);
    input.current?.blur();
  }

  function run(value: string) {
    const command = parseCommand(value, current, ibkr);
    if (!command) return;
    try {
      const entry = value.trim().toUpperCase();
      localStorage.setItem(
        HISTORY_KEY,
        JSON.stringify(
          [entry, ...readHistory().filter((item) => item !== entry)].slice(
            0,
            50,
          ),
        ),
      );
    } catch {}
    setRecall(-1);
    onCommand(command);
    close();
  }

  const entryKey = (item: Suggestion) => `${item.group}|${item.value}`;
  const active = selected
    ? suggestions.findIndex((item) => entryKey(item) === selected)
    : -1;
  const setActive = (index: number) =>
    setSelected(suggestions[index] ? entryKey(suggestions[index]) : null);
  const showList = open && suggestions.length > 0;
  return (
    <form
      className="command-line"
      role="search"
      data-open={showList || undefined}
      onSubmit={(event) => {
        event.preventDefault();
        const chosen =
          showList && active >= 0 ? suggestions[active] : undefined;
        if (chosen) return run(chosen.value);
        run(text);
      }}
    >
      <label htmlFor="command-input" className="sr-only">
        Command: ticker and function, for example AAPL DES
      </label>
      <span className="command-prompt" aria-hidden>
        {current ? `${current} >` : ">"}
      </span>
      <input
        id="command-input"
        ref={input}
        autoComplete="off"
        spellCheck={false}
        placeholder="Type anywhere · AAPL DES · RISK · PORT"
        value={text}
        maxLength={80}
        role="combobox"
        aria-expanded={showList}
        aria-controls="command-suggestions"
        aria-activedescendant={
          showList && suggestions[active] ? `command-${active}` : undefined
        }
        onChange={(event) => {
          setText(event.target.value.toUpperCase());
          setOpen(true);
          setActive(-1);
          setRecall(-1);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(event) => {
          const browsing = recall >= 0 || (!typed && active < 0);
          if (browsing && event.key === "ArrowUp") {
            event.preventDefault();
            const past = readHistory();
            const next = Math.min(past.length - 1, recall + 1);
            setRecall(next);
            setText(next >= 0 ? (past[next] ?? "") : "");
            setOpen(false);
          } else if (recall >= 0 && event.key === "ArrowDown") {
            event.preventDefault();
            const next = recall - 1;
            setRecall(next);
            setText(next >= 0 ? (readHistory()[next] ?? "") : "");
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            setOpen(true);
            setActive(Math.min(suggestions.length - 1, active + 1));
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActive(Math.max(-1, active - 1));
          } else if (event.key === "Escape") {
            event.preventDefault();
            close();
          } else if (
            event.key === "Tab" &&
            !event.shiftKey &&
            showList &&
            suggestions[Math.max(0, active)]
          ) {
            event.preventDefault();
            setText(suggestions[Math.max(0, active)].complete);
            setActive(-1);
          } else if (event.key === "Backspace" && !text) {
            close();
          }
        }}
      />
      <kbd className="command-key" aria-hidden>
        /
      </kbd>
      <button type="submit" className="command-go" title="Run (Enter)">
        GO
      </button>
      {showList ? (
        <div className="command-palette">
          <ul
            id="command-suggestions"
            className="command-suggestions"
            role="listbox"
          >
            {suggestions.map((item, index) => {
              const heading =
                index === 0 || suggestions[index - 1].group !== item.group
                  ? item.group
                  : null;
              return (
                <li
                  key={`${item.group}-${item.value}-${index}`}
                  id={`command-${index}`}
                  role="option"
                  aria-selected={index === active}
                  data-heading={heading ?? undefined}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    run(item.value);
                  }}
                  onMouseEnter={() => setActive(index)}
                >
                  <b>{item.code}</b>
                  <span>{item.label}</span>
                  <small>{item.detail}</small>
                </li>
              );
            })}
          </ul>
          <footer className="command-hints" aria-hidden>
            <span>
              <kbd>↵</kbd> run
            </span>
            <span>
              <kbd>Tab</kbd> complete
            </span>
            <span>
              <kbd>↑</kbd>
              <kbd>↓</kbd> select
            </span>
            <span>
              <kbd>Esc</kbd> close
            </span>
            <span>
              <kbd>?</kbd> all functions
            </span>
          </footer>
        </div>
      ) : null}
    </form>
  );
}

export function CommandHelp({
  close,
  onTour,
  onChangelog,
}: {
  close: () => void;
  onTour?: () => void;
  onChangelog?: () => void;
}) {
  const ibkr = useIbkr();
  const sections = [
    {
      title: "Ticker functions · TICKER FN <GO>",
      items: [...securityFunctions, ...(ibkr ? ibkrFunctions : [])].map(
        ({ code, label, detail }) => ({ code, label, detail }),
      ),
    },
    {
      title: "Monitors",
      items: monitorFunctions.map(({ code, label, detail }) => ({
        code,
        label,
        detail,
      })),
    },
    {
      title: "Function keys",
      items: functionKeys.map(({ key, command, label }) => ({
        code: key,
        label: command,
        detail: label,
      })),
    },
    {
      title: "Keyboard",
      items: shortcuts.map(({ keys, label }) => ({
        code: keys,
        label: "",
        detail: label,
      })),
    },
    {
      title: "Workspace",
      items: [...workspaceFunctions, ...(ibkr ? [liveMarketsEntry] : [])].map(
        ({ code, label, detail }) => ({ code, label, detail }),
      ),
    },
  ];
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="command-help">
        <DialogHeader>
          <DialogTitle>Function directory</DialogTitle>
          <DialogDescription>
            Type a ticker, then a function, and press Enter: <kbd>NVDA ANR</kbd>
            . A function on its own applies to the security on screen. Monitors
            take tickers too: <kbd>CORR AAPL MSFT NVDA</kbd>. Just start typing
            anywhere to open the command line, or press <kbd>/</kbd>;{" "}
            <kbd>↑</kbd> recalls earlier commands, and a function&apos;s number
            (<kbd>12</kbd>) opens it for the security on screen. On a chart,{" "}
            <kbd>⇧T</kbd> draws a trend line, <kbd>⇧F</kbd> a Fibonacci,{" "}
            <kbd>⇧H</kbd> a level and <kbd>Esc</kbd> returns to the cursor.
            Bloomberg-style yellow keys such as <kbd>US EQUITY</kbd> and{" "}
            <kbd>&lt;GO&gt;</kbd> are accepted and ignored.
          </DialogDescription>
          <div className="flex flex-wrap gap-2">
            {onTour ? (
              <button type="button" className="chip help-tour" onClick={onTour}>
                Take the guided tour
              </button>
            ) : null}
            {onChangelog ? (
              <button type="button" className="chip" onClick={onChangelog}>
                What’s new
              </button>
            ) : null}
          </div>
        </DialogHeader>
        {sections.map((section) => (
          <section key={section.title}>
            <h3>{section.title}</h3>
            <dl>
              {section.items.map((item) => (
                <div key={item.code}>
                  <dt>{item.code}</dt>
                  <dd>
                    <strong>{item.label}</strong> {item.detail}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </DialogContent>
    </Dialog>
  );
}
