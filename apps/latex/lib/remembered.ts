import { useState } from "react";

/** A preference this browser keeps between visits. */
export function useRemembered(
  key: string,
  initial: number,
): [number, (value: number) => void] {
  const [value, setValue] = useState(() => {
    const stored = Number(localStorage.getItem(key) ?? Number.NaN);
    return Number.isFinite(stored) ? stored : initial;
  });
  return [
    value,
    (next) => {
      setValue(next);
      localStorage.setItem(key, String(next));
    },
  ];
}
