"use client";

import {
  createContext,
  Fragment,
  type ReactNode,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

/** Next hides a page you leave and keeps its state; this runs as it goes. */
export function useOnHide(run: () => void) {
  const onHide = useEffectEvent(run);
  useLayoutEffect(() => () => onHide(), []);
}

const UsedContext = createContext<() => void>(() => {});

/** Starts a form over on the next visit once it has made its record; an unfinished draft stays. */
export function FreshForm({ children }: { children: ReactNode }) {
  const [visit, setVisit] = useState(0);
  const used = useRef(false);
  const markUsed = () => {
    used.current = true;
  };
  useOnHide(() => {
    if (!used.current) return;
    used.current = false;
    setVisit((current) => current + 1);
  });
  return (
    <UsedContext value={markUsed}>
      <Fragment key={visit}>{children}</Fragment>
    </UsedContext>
  );
}

/** Called by a form inside `FreshForm` when its record exists. */
export const useMarkUsed = () => useContext(UsedContext);
