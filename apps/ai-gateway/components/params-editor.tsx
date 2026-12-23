"use client";

import { ChoiceGroup } from "@repo/console/settings";
import { cn } from "@repo/ui/utils";
import { useId } from "react";
import { PARAMS, type ParamsDraft, paramIssue } from "@/lib/drafts";
import { TextInput } from "./form";

/** The sampling fields of the contract; empty means the level below decides. */
export function ParamsEditor({
  value,
  onChange,
  inherited,
  dense = false,
}: {
  value: ParamsDraft;
  onChange: (value: ParamsDraft) => void;
  /** What applies when a field is empty, shown in its place. */
  inherited?: ParamsDraft;
  dense?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-3">
      <div
        className={cn(
          "grid grid-cols-2 gap-x-4 gap-y-3",
          !dense && "sm:grid-cols-4",
        )}
      >
        {PARAMS.map(({ key, label, placeholder }) => {
          const issue = paramIssue(value, key);
          return (
            <div key={key} className="flex min-w-0 flex-col gap-1">
              <label
                htmlFor={`${id}-${key}`}
                className="text-xs text-muted-foreground"
              >
                {label}
              </label>
              <TextInput
                id={`${id}-${key}`}
                inputMode="decimal"
                value={value.numbers[key]}
                placeholder={inherited?.numbers[key] || placeholder}
                invalid={issue !== null}
                className="tabular-nums"
                onChange={(event) =>
                  onChange({
                    ...value,
                    numbers: { ...value.numbers, [key]: event.target.value },
                  })
                }
              />
              {issue ? (
                <p role="alert" className="text-xs text-status-critical">
                  {issue}
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="flex items-center gap-3">
        <span className="text-xs text-muted-foreground">Thinking</span>
        <ChoiceGroup
          name={`${id}-thinking`}
          label="Thinking"
          value={value.thinking}
          options={[
            { value: "default", label: "Default" },
            { value: "on", label: "On" },
            { value: "off", label: "Off" },
          ]}
          onChange={(thinking) => onChange({ ...value, thinking })}
        />
      </div>
    </div>
  );
}
