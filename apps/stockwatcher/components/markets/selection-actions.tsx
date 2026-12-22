"use client";

import { useState } from "react";
import { PromptDialog } from "@/components/ui/prompt-dialog";
import { type DashboardState, dashboardSchema } from "@/lib/assistant-types";
import type { Workspace } from "@/lib/models";
import { encodeOverlay } from "@/lib/overlay";
import type { SaveWorkspace } from "./use-universe";

const COMPARE = 6;
const OVERLAY = 8;
const LIST_MAX = 120;
const NEW = "new";

/** What to do with the ticked rows: compare, overlay or keep them in a watchlist. */
export function SelectionActions({
  symbols,
  clear,
  open,
  watchlists,
  save,
  notify,
}: {
  symbols: string[];
  clear: () => void;
  open: (state: DashboardState) => void;
  watchlists: Workspace["watchlists"];
  save: SaveWorkspace;
  notify: (text: string, error?: boolean) => void;
}) {
  const [naming, setNaming] = useState(false);
  const known = symbols.filter(
    (symbol) => dashboardSchema.shape.ticker.safeParse(symbol).success,
  );
  const store = (
    message: string,
    change: (data: Workspace) => Workspace,
  ): Promise<void> =>
    save(change).then(
      () => {
        notify(message);
        clear();
      },
      (error: Error) => notify(error.message, true),
    );
  const add = (id: string) => {
    const list = watchlists.find((item) => item.id === id);
    if (!list) return;
    const next = [...new Set([...list.symbols, ...known])];
    if (next.length > LIST_MAX) {
      notify(
        `${list.name} would hold ${next.length} symbols; the limit is ${LIST_MAX}.`,
        true,
      );
      return;
    }
    void store(
      `${next.length - list.symbols.length} added to ${list.name}.`,
      (data) => ({
        ...data,
        watchlists: data.watchlists.map((item) =>
          item.id === id
            ? { ...item, symbols: [...new Set([...item.symbols, ...known])] }
            : item,
        ),
      }),
    );
  };
  return (
    <div className="mkt-selection" role="group" aria-label="Selected stocks">
      <strong>{symbols.length} selected</strong>
      <button
        type="button"
        className="chip"
        disabled={known.length < 2 || known.length > COMPARE}
        title={`Compare 2 to ${COMPARE} stocks`}
        onClick={() =>
          open({
            view: "markets",
            fn: "MAP",
            ticker: known[0],
            symbols: known,
          })
        }
      >
        Compare
      </button>
      <button
        type="button"
        className="chip"
        disabled={!known.length || known.length > OVERLAY}
        title={`Overlay up to ${OVERLAY} stocks, rebased`}
        onClick={() =>
          open({
            view: "overlay",
            spec: encodeOverlay(
              known.map((expr) => ({
                expr,
                axis: "left",
                mode: known.length > 1 ? "rebased" : "price",
                invert: false,
                studies: [],
              })),
            ),
          })
        }
      >
        Overlay
      </button>
      <select
        className="studio-select"
        aria-label="Add to a watchlist"
        value=""
        disabled={!known.length || known.length > LIST_MAX}
        onChange={(event) => {
          if (event.target.value === NEW) setNaming(true);
          else add(event.target.value);
        }}
      >
        <option value="" disabled>
          Add to watchlist
        </option>
        {watchlists.map((list) => (
          <option key={list.id} value={list.id}>
            {list.name}
          </option>
        ))}
        <option value={NEW}>New watchlist</option>
      </select>
      <button type="button" className="chip" onClick={clear}>
        Clear
      </button>
      {naming ? (
        <PromptDialog
          title="New watchlist"
          label="Name"
          maxLength={120}
          problem={() =>
            watchlists.length >= 30
              ? "You can keep up to 30 watchlists. Delete one first."
              : null
          }
          confirmLabel="Create"
          onSubmit={(name) =>
            void store(`${known.length} added to ${name}.`, (data) => ({
              ...data,
              watchlists: [
                ...data.watchlists,
                { id: crypto.randomUUID(), name, symbols: known },
              ],
            }))
          }
          onClose={() => setNaming(false)}
        />
      ) : null}
    </div>
  );
}
