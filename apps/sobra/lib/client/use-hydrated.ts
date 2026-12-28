import { useSyncExternalStore } from "react";

const never = () => () => undefined;

/** False on the server and the first pass, for text only the browser knows. */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
}
