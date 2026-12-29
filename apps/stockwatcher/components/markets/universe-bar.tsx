"use client";

import { SlidersHorizontal, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Segment } from "@/components/alt/market";
import { Button } from "@/components/ui/button";
import { PromptDialog } from "@/components/ui/prompt-dialog";
import {
  applyUniverse,
  capBands,
  clearCriterion,
  defaultUniverseName,
  describeFilter,
  type Region,
  regionLabels,
  regions,
  universeFilterSchema,
} from "@/lib/universe";
import { UniverseDialog } from "./universe-dialog";
import type { UniverseData, UniverseEditor } from "./use-universe";

const everything = (region: Region) => universeFilterSchema.parse({ region });
const counted = new Intl.NumberFormat("en-US");

/** Which stocks are in play: the saved universe, its size band and every criterion in force. */
export function UniverseBar({
  editor,
  data,
  matches,
  compact,
}: {
  editor: UniverseEditor;
  data: UniverseData;
  matches: number;
  /** Only the picker, the count and unsaved edits. */
  compact?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [naming, setNaming] = useState(false);
  const { active, filter, dirty, saved, setFilter } = editor;
  const criteria = describeFilter(filter);
  const covered = useMemo(
    () => applyUniverse(data.rows, everything(filter.region)).length,
    [data.rows, filter.region],
  );
  const problem = editor.problem(active.name, active.id);
  return (
    <div className="mkt-universe">
      <div className="mkt-universe-row">
        <label className="graph-select">
          <span className="sr-only">Universe</span>
          <select
            value={active.id ?? ""}
            onChange={(event) =>
              void editor.activate(event.target.value || null)
            }
          >
            <option value="">{defaultUniverseName}</option>
            {saved.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        {compact ? null : (
          <>
            <Segment
              label="Region"
              value={filter.region}
              options={regions.map((region) => [region, regionLabels[region]])}
              onChange={(region) => setFilter({ ...filter, region })}
            />
            <div className="seg" role="group" aria-label="Market cap band">
              {capBands.map((band) => {
                const on =
                  filter.marketCap.min === band.min &&
                  filter.marketCap.max === band.max;
                return (
                  <button
                    key={band.label}
                    type="button"
                    title={band.detail}
                    aria-pressed={on}
                    onClick={() =>
                      setFilter({
                        ...filter,
                        marketCap: on
                          ? { min: null, max: null }
                          : { min: band.min, max: band.max },
                      })
                    }
                  >
                    {band.label}
                  </button>
                );
              })}
            </div>
          </>
        )}
        <Button variant="outline" size="xs" onClick={() => setEditing(true)}>
          <SlidersHorizontal /> Filters
        </Button>
        <span className="mkt-count" aria-live="polite">
          <strong>{counted.format(matches)}</strong> of{" "}
          {counted.format(covered)} stocks
        </span>
      </div>
      {filter.region !== "us" && data.europe === false ? (
        <p className="muted" role="status">
          European stocks are still being gathered. They appear here in a few
          minutes.
        </p>
      ) : null}
      {compact && !dirty ? null : (
        <div className="mkt-criteria">
          {(compact ? [] : criteria).map((part) => (
            <span key={part.key} className="chip">
              {part.text}
              <button
                type="button"
                aria-label={`Remove ${part.text}`}
                onClick={() => setFilter(clearCriterion(filter, part.key))}
              >
                <X aria-hidden />
              </button>
            </span>
          ))}
          {criteria.length || compact ? null : (
            <span className="muted">No filters: every stock covered</span>
          )}
          {dirty ? (
            <span className="mkt-draft">
              Not saved
              {active.id ? (
                <button
                  type="button"
                  className="chip"
                  disabled={problem !== null}
                  title={problem ?? undefined}
                  onClick={() => void editor.saveChanges()}
                >
                  Save
                </button>
              ) : null}
              <button
                type="button"
                className="chip"
                onClick={() => setNaming(true)}
              >
                Save as new
              </button>
              <button type="button" className="chip" onClick={editor.revert}>
                Revert
              </button>
            </span>
          ) : null}
        </div>
      )}
      {editing ? (
        <UniverseDialog
          editor={editor}
          data={data}
          matches={matches}
          covered={covered}
          close={() => setEditing(false)}
        />
      ) : null}
      {naming ? (
        <PromptDialog
          title="Save universe"
          label="Name"
          placeholder="Liquid large caps"
          maxLength={60}
          problem={(name) => editor.problem(name, null)}
          onSubmit={(name) => void editor.saveAs(name)}
          onClose={() => setNaming(false)}
        />
      ) : null}
    </div>
  );
}
