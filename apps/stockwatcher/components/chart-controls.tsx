"use client";

import {
  BarChart3,
  CandlestickChart,
  ChartCandlestick,
  ChartLine,
  ChartNoAxesCombined,
  Check,
  ChevronDown,
  Layers,
  type LucideIcon,
} from "lucide-react";
import { DropdownMenu, Popover } from "radix-ui";
import { useState } from "react";
import { type BarSize, barLabels, intervalIssue } from "@/lib/chart-interval";
import { type StudyKey, studies, studyInfo } from "@/lib/indicators";
import {
  type ChartPreferences,
  type ChartStyle,
  type CustomAverage,
  type CustomPane,
  chartStyleLabels,
  chartStyles,
} from "@/lib/models";
import { type ChartInterval, chartIntervals } from "@/lib/universes";
import { AverageEditor, PaneEditor } from "./chart/studio-controls";
import { studyColors } from "./chart/study-specs";

const styleIcons: Record<ChartStyle, LucideIcon> = {
  line: ChartLine,
  area: ChartNoAxesCombined,
  candles: ChartCandlestick,
  hollow: CandlestickChart,
  bars: BarChart3,
  heikin: ChartCandlestick,
};

export function StylePicker({
  value,
  onChange,
}: {
  value: ChartStyle;
  onChange: (style: ChartStyle) => void;
}) {
  const Icon = styleIcons[value];
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="chip chip-menu chart-type"
          title="Chart type"
          aria-label={`Chart type: ${chartStyleLabels[value]}`}
        >
          <Icon aria-hidden size={14} />
          <span>{chartStyleLabels[value]}</span>
          <ChevronDown aria-hidden size={12} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="menu-content"
          align="start"
          sideOffset={4}
        >
          <DropdownMenu.RadioGroup
            value={value}
            onValueChange={(next) => {
              const style = chartStyles.find((item) => item === next);
              if (style) onChange(style);
            }}
          >
            {chartStyles.map((style) => {
              const ItemIcon = styleIcons[style];
              return (
                <DropdownMenu.RadioItem
                  key={style}
                  value={style}
                  className="menu-item"
                >
                  <ItemIcon aria-hidden />
                  {chartStyleLabels[style]}
                  <DropdownMenu.ItemIndicator className="menu-check">
                    <Check size={13} />
                  </DropdownMenu.ItemIndicator>
                </DropdownMenu.RadioItem>
              );
            })}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function IntervalPicker({
  value,
  shown,
  days,
  ticker,
  onChange,
}: {
  /** The chosen size, and the one the loaded chart was drawn with. */
  value: ChartInterval;
  shown?: BarSize;
  /** Calendar days the chart covers. */
  days: number;
  ticker: string;
  onChange: (interval: ChartInterval) => void;
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="chip chip-menu" title="Bar size">
          <span>
            {value === "auto" ? `Auto${shown ? ` ${shown}` : ""}` : value}
          </span>
          <ChevronDown aria-hidden size={12} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="menu-content interval-menu"
          align="start"
          sideOffset={4}
        >
          <DropdownMenu.Label className="menu-label study-group">
            Bar size
          </DropdownMenu.Label>
          <DropdownMenu.RadioGroup
            value={value}
            onValueChange={(next) => {
              const interval = chartIntervals.find((item) => item === next);
              if (interval) onChange(interval);
            }}
          >
            {chartIntervals.map((item) => {
              const issue =
                item === "auto" ? null : intervalIssue(item, days, ticker);
              return (
                <DropdownMenu.RadioItem
                  key={item}
                  value={item}
                  className="menu-item interval-item"
                  disabled={issue != null}
                >
                  <span>
                    {item === "auto" ? "Automatic" : barLabels[item]}
                    {issue || item === "auto" ? (
                      <small>{issue ?? "Most detail the period allows"}</small>
                    ) : null}
                  </span>
                  <DropdownMenu.ItemIndicator className="menu-check">
                    <Check size={13} />
                  </DropdownMenu.ItemIndicator>
                </DropdownMenu.RadioItem>
              );
            })}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const groups = [...new Set(studies.map((item) => item.group))];
const MAX_STUDIES = 12;

/** Every study, custom average and custom pane behind one button. */
export function IndicatorMenu({
  value,
  onChange,
  averages,
  onAverages,
  panes,
  onPanes,
}: {
  value: StudyKey[];
  onChange: (studies: StudyKey[]) => void;
  averages: CustomAverage[];
  onAverages: (averages: CustomAverage[]) => void;
  panes: CustomPane[];
  onPanes: (panes: CustomPane[]) => void;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const found = studies.filter((item) =>
    `${item.label} ${item.short} ${item.description}`
      .toLowerCase()
      .includes(needle),
  );
  const count = value.length + averages.length + panes.length;
  return (
    <Popover.Root onOpenChange={() => setQuery("")}>
      <Popover.Trigger asChild>
        <button type="button" className="chip chip-menu" title="Indicators">
          <Layers aria-hidden size={14} />
          <span>Indicators{count ? ` · ${count}` : ""}</span>
          <ChevronDown aria-hidden size={12} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="menu-content indicator-menu"
          align="start"
          sideOffset={4}
          collisionPadding={8}
        >
          <input
            className="studio-select indicator-search"
            type="search"
            aria-label="Find an indicator"
            placeholder="Find an indicator"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <div className="indicator-list">
            {groups.map((group) => {
              const items = found.filter((item) => item.group === group);
              return items.length ? (
                <fieldset key={group}>
                  <legend className="study-group">{group}</legend>
                  {items.map((item) => {
                    const on = value.includes(item.key);
                    return (
                      <label key={item.key} title={item.description}>
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={!on && value.length >= MAX_STUDIES}
                          onChange={() =>
                            onChange(
                              on
                                ? value.filter((key) => key !== item.key)
                                : [...value, item.key],
                            )
                          }
                        />
                        <span>{item.label}</span>
                        <i
                          className="study-swatch"
                          style={{
                            background:
                              studyColors[item.key] ??
                              "var(--muted-foreground)",
                          }}
                          aria-hidden
                        />
                      </label>
                    );
                  })}
                </fieldset>
              ) : null;
            })}
            {found.length ? null : (
              <p className="muted">No indicator matches “{query.trim()}”.</p>
            )}
          </div>
          <AverageEditor value={averages} onChange={onAverages} />
          <PaneEditor value={panes} onChange={onPanes} />
          {count ? (
            <button
              type="button"
              className="indicator-clear"
              onClick={() => {
                onChange([]);
                onAverages([]);
                onPanes([]);
              }}
            >
              Remove all indicators
            </button>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function StudyChips({
  value,
  onRemove,
}: {
  value: StudyKey[];
  onRemove: (key: StudyKey) => void;
}) {
  if (!value.length) return null;
  return (
    <ul className="study-chips" aria-label="Active studies">
      {value.map((key) => (
        <li key={key}>
          <button
            type="button"
            title={`Remove ${studyInfo.get(key)?.label}`}
            onClick={() => onRemove(key)}
          >
            <i
              className="study-swatch"
              style={{
                background: studyColors[key] ?? "var(--muted-foreground)",
              }}
              aria-hidden
            />
            {studyInfo.get(key)?.short}
            <span aria-hidden>×</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export const samePreferences = (a: ChartPreferences, b: ChartPreferences) =>
  a.style === b.style &&
  a.range === b.range &&
  a.interval === b.interval &&
  a.volume.auto === b.volume.auto &&
  a.volume.period === b.volume.period &&
  a.log === b.log &&
  (a.scale ?? "linear") === (b.scale ?? (b.log ? "log" : "linear")) &&
  a.studies.join() === b.studies.join() &&
  JSON.stringify(a.averages ?? []) === JSON.stringify(b.averages ?? []) &&
  JSON.stringify(a.panes ?? []) === JSON.stringify(b.panes ?? []) &&
  JSON.stringify(a.appearance ?? {}) === JSON.stringify(b.appearance ?? {});
