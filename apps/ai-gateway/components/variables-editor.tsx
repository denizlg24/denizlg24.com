"use client";

import { useId } from "react";
import { TextArea } from "./form";

export function VariablesEditor({
  names,
  values,
  onChange,
}: {
  names: readonly string[];
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-3">
      {names.map((name) => (
        <div key={name} className="flex flex-col gap-1">
          <label
            htmlFor={`${id}-${name}`}
            className="font-mono text-xs text-muted-foreground"
          >
            {name}
          </label>
          <TextArea
            id={`${id}-${name}`}
            rows={1}
            className="max-h-60 min-h-8"
            value={values[name] ?? ""}
            onChange={(event) =>
              onChange({ ...values, [name]: event.target.value })
            }
          />
        </div>
      ))}
    </div>
  );
}
