"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  defaultUniverseName,
  describeFilter,
  isEuropean,
  type StockRow,
  universeFilterSchema,
} from "@/lib/universe";
import { FilterFields } from "./filter-fields";
import { FundFilters } from "./fund-filters";
import { TokenPicker } from "./token-picker";
import { useFunds } from "./use-funds";
import type { UniverseData, UniverseEditor } from "./use-universe";

const counted = new Intl.NumberFormat("en-US");

function tally(
  rows: StockRow[],
  read: (row: StockRow) => string | null,
): [string, number][] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = read(row);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => a[0].localeCompare(b[0]));
}

function Choices({
  legend,
  items,
  value,
  onChange,
}: {
  legend: string;
  items: [string, number][];
  value: string[];
  onChange: (value: string[]) => void;
}) {
  return (
    <fieldset className="mkt-choices">
      <legend>{legend}</legend>
      {items.map(([item, count]) => {
        const on = value.includes(item);
        return (
          <button
            key={item}
            type="button"
            className="chip"
            aria-pressed={on}
            onClick={() =>
              onChange(
                on ? value.filter((other) => other !== item) : [...value, item],
              )
            }
          >
            {item} <small>{counted.format(count)}</small>
          </button>
        );
      })}
    </fieldset>
  );
}

function SavedUniverses({ editor }: { editor: UniverseEditor }) {
  const [renaming, setRenaming] = useState<{ id: string; name: string }>();
  const [deleting, setDeleting] = useState<string>();
  const problem = renaming ? editor.problem(renaming.name, renaming.id) : null;
  const inUse = (id: string | null) => editor.active.id === id;
  return (
    <section className="section mkt-saved">
      <header className="section-head">
        <h2>Saved universes</h2>
      </header>
      <ul className="ruled-list">
        <li>
          <strong>{defaultUniverseName}</strong>
          <span className="meta">Default</span>
          {inUse(null) ? (
            <span className="tag">In use</span>
          ) : (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => void editor.activate(null)}
            >
              Use
            </Button>
          )}
        </li>
        {editor.saved.map((item) =>
          renaming?.id === item.id ? (
            <li key={item.id}>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (problem) return;
                  void editor.rename(item.id, renaming.name);
                  setRenaming(undefined);
                }}
              >
                <Input
                  autoFocus
                  aria-label={`New name for ${item.name}`}
                  aria-invalid={problem !== null || undefined}
                  maxLength={60}
                  value={renaming.name}
                  onChange={(event) =>
                    setRenaming({ id: item.id, name: event.target.value })
                  }
                />
                <Button type="submit" size="sm" disabled={problem !== null}>
                  Rename
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setRenaming(undefined)}
                >
                  Cancel
                </Button>
              </form>
              {problem ? <p role="alert">{problem}</p> : null}
            </li>
          ) : (
            <li key={item.id}>
              <strong>{item.name}</strong>
              <span className="meta">
                {describeFilter(item.filter)
                  .map((part) => part.text)
                  .join(" · ") || "No filters"}
              </span>
              {inUse(item.id) ? (
                <span className="tag">In use</span>
              ) : (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => void editor.activate(item.id)}
                >
                  Use
                </Button>
              )}
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setRenaming({ id: item.id, name: item.name })}
              >
                Rename
              </Button>
              <Button
                variant={deleting === item.id ? "destructive" : "ghost"}
                size="xs"
                onBlur={() => setDeleting(undefined)}
                onClick={() => {
                  if (deleting === item.id)
                    void editor.remove(item.id, item.name);
                  else setDeleting(item.id);
                }}
              >
                {deleting === item.id ? "Confirm delete" : "Delete"}
              </Button>
            </li>
          ),
        )}
      </ul>
    </section>
  );
}

/** Every criterion of the universe. Changes apply at once; the footer decides what is kept. */
export function UniverseDialog({
  editor,
  data,
  matches,
  covered,
  close,
}: {
  editor: UniverseEditor;
  data: UniverseData;
  matches: number;
  covered: number;
  close: () => void;
}) {
  const { active, filter, dirty, setFilter } = editor;
  const funds = useFunds(filter.region, filter.funds);
  const [name, setName] = useState("");
  const [tried, setTried] = useState(false);
  const rows = useMemo(
    () =>
      data.rows.filter(
        (row) =>
          filter.region === "all" ||
          isEuropean(row) === (filter.region === "europe"),
      ),
    [data.rows, filter.region],
  );
  const sectors = useMemo(() => tally(rows, (row) => row.sector), [rows]);
  const exchanges = useMemo(() => tally(rows, (row) => row.exchange), [rows]);
  const industries = useMemo(
    () =>
      tally(
        filter.sectors.length
          ? rows.filter(
              (row) => row.sector && filter.sectors.includes(row.sector),
            )
          : rows,
        (row) => row.industry,
      ).map(([value, count]) => ({ value, detail: `${count} stocks` })),
    [rows, filter.sectors],
  );
  const tickers = useMemo(
    () => rows.map((row) => ({ value: row.symbol, detail: row.name })),
    [rows],
  );
  const update = editor.problem(active.name, active.id);
  const create = editor.problem(name, null);
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="universe-dialog sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>Filters · {active.name}</DialogTitle>
          <DialogDescription aria-live="polite">
            <strong>{counted.format(matches)}</strong> of{" "}
            {counted.format(covered)} stocks
          </DialogDescription>
        </DialogHeader>
        <div className="universe-body">
          <div className="universe-ranges">
            <FilterFields filter={filter} onChange={setFilter} />
          </div>
          <div className="universe-lists">
            <Choices
              legend="Sectors"
              items={sectors}
              value={filter.sectors}
              onChange={(next) => setFilter({ ...filter, sectors: next })}
            />
            <TokenPicker
              label="Industries"
              options={industries}
              value={filter.industries}
              onChange={(next) => setFilter({ ...filter, industries: next })}
              placeholder="Semiconductors"
              max={60}
            />
            <Choices
              legend="Exchanges"
              items={exchanges}
              value={filter.exchanges}
              onChange={(next) =>
                setFilter({ ...filter, exchanges: next.slice(0, 10) })
              }
            />
            <fieldset className="mkt-choices">
              <legend>ETFs</legend>
              {([true, false] as const).map((funds) => (
                <button
                  key={String(funds)}
                  type="button"
                  className="chip"
                  aria-pressed={filter.funds === funds}
                  onClick={() => setFilter({ ...filter, funds })}
                >
                  {funds ? "Keep on boards" : "Leave out"}
                </button>
              ))}
            </fieldset>
            <TokenPicker
              label="Always include"
              options={tickers}
              value={filter.include}
              onChange={(next) =>
                setFilter({
                  ...filter,
                  include: next,
                  exclude: filter.exclude.filter(
                    (item) => !next.includes(item),
                  ),
                })
              }
              placeholder="Ticker or company, whatever the filters say"
              max={200}
            />
            <TokenPicker
              label="Never include"
              options={tickers}
              value={filter.exclude}
              onChange={(next) =>
                setFilter({
                  ...filter,
                  exclude: next,
                  include: filter.include.filter(
                    (item) => !next.includes(item),
                  ),
                })
              }
              placeholder="Ticker or company"
              max={200}
            />
          </div>
          {filter.funds ? (
            <section className="section universe-etfs">
              <header className="section-head">
                <h2>ETF filters</h2>
              </header>
              <FundFilters
                filter={filter.etf}
                rows={funds.rows}
                onChange={(etf) => setFilter({ ...filter, etf })}
              />
            </section>
          ) : null}
          <SavedUniverses editor={editor} />
        </div>
        <form
          className="universe-foot"
          onSubmit={(event) => {
            event.preventDefault();
            setTried(true);
            if (create) return;
            void editor.saveAs(name).then((saved) => {
              if (!saved) return;
              setName("");
              setTried(false);
            });
          }}
        >
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setFilter(universeFilterSchema.parse({}))}
          >
            Clear filters
          </Button>
          {dirty ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={editor.revert}
            >
              Revert
            </Button>
          ) : null}
          <span className="universe-save">
            {tried && create ? <span role="alert">{create}</span> : null}
            <Input
              aria-label="Name for a new universe"
              aria-invalid={(tried && create !== null) || undefined}
              placeholder="Name to save as new"
              maxLength={60}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <Button type="submit" variant="outline" size="sm">
              Save as new
            </Button>
            {active.id && dirty ? (
              <Button
                type="button"
                size="sm"
                disabled={update !== null}
                title={update ?? undefined}
                onClick={() => void editor.saveChanges()}
              >
                Save {active.name}
              </Button>
            ) : (
              <Button type="button" size="sm" onClick={close}>
                Done
              </Button>
            )}
          </span>
        </form>
      </DialogContent>
    </Dialog>
  );
}
