"use client";

import type { SobraMe, SobraMePatch } from "@repo/schemas/sobra";
import { useMutation } from "@tanstack/react-query";

import { write } from "@/lib/client/api";
import { PickerField } from "./picker";
import { Failure } from "./ui";

const PAYDAY = "payday";

const ORDINALS = new Intl.PluralRules("en-GB", { type: "ordinal" });
const ENDINGS: Partial<Record<Intl.LDMLPluralRule, string>> = {
  one: "st",
  two: "nd",
  few: "rd",
};
const nth = (day: number) => `${day}${ENDINGS[ORDINALS.select(day)] ?? "th"}`;

const DAYS = Array.from({ length: 28 }, (_, index) => {
  const day = index + 1;
  return {
    value: String(day),
    label: `The ${nth(day)}`,
    detail: day === 1 ? "Whole months" : `${nth(day)} to ${nth(day - 1)}`,
  };
});

/** The day every budget starts again. */
export function MonthStartField({
  me,
  className,
}: {
  me: SobraMe;
  className?: string;
}) {
  const edit = useMutation({
    mutationFn: (patch: SobraMePatch) => write("me", "PATCH", patch),
  });
  // Shows the answer on the tap; the next read settles it.
  const start =
    (edit.isPending ? edit.variables.monthStart : null) ?? me.monthStart;
  return (
    <div className={className}>
      <PickerField
        label="Month starts on"
        value={start.kind === "payday" ? PAYDAY : String(start.day)}
        onChange={(picked) =>
          edit.mutate({
            monthStart:
              picked === PAYDAY
                ? { kind: "payday" }
                : { kind: "day", day: Number(picked) },
          })
        }
        options={[
          ...(me.salaryKnown || start.kind === "payday"
            ? [
                {
                  value: PAYDAY,
                  label: "Payday",
                  detail: "When the salary arrives",
                },
              ]
            : []),
          ...DAYS,
        ]}
      />
      <Failure error={edit.error} />
    </div>
  );
}
