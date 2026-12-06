"use client";

import { errorMessage, isApiError } from "@repo/cloud-ui/api-error";
import type { Operation, Resource } from "@repo/schemas/platform";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { changedPaths, stableJson } from "@/lib/console/diff";
import { platform, type WriteResult } from "@/lib/platform";
import {
  ALL,
  estateQuery,
  groupContentsQuery,
  operationsQuery,
  resourceQuery,
} from "@/lib/platform-queries";
import type { Plan, ProposedChange, Writer } from "./writers";

const POLL_MS = 2_000;
const PLAN_DEBOUNCE_MS = 350;

export class ConflictError extends Error {
  constructor(readonly paths: string[]) {
    super("Changed underneath");
    this.name = "ConflictError";
  }
}

/** The API answers an `If-Match` miss with 409 ETAG_MISMATCH (412 tolerated). */
export function isEtagMismatch(error: unknown): boolean {
  return (
    isApiError(error) &&
    (error.code === "ETAG_MISMATCH" || error.status === 412)
  );
}

function isOpen(operation: Operation): boolean {
  return operation.status === "Accepted" || operation.status === "Running";
}

function groupOfId(id: string): string {
  return id.split("/")[2] ?? "";
}

/** Everything a write may have changed the answer of. */
export function refreshAfterWrite(id: string): void {
  resourceQuery.invalidate(id);
  groupContentsQuery.invalidate(groupOfId(id));
  estateQuery.invalidate(ALL);
}

/**
 * Follows one accepted (202) operation to the end: polls it, keeps the
 * header's operations indicator fresh, and refetches the target when it
 * finishes.
 */
export function useTrackedOperation() {
  const [operation, setOperation] = useState<Operation | null>(null);

  useEffect(() => {
    if (!operation || !isOpen(operation)) return;
    const timer = setTimeout(async () => {
      try {
        const { data } = await platform.operations.get(operation.id);
        setOperation(data);
        if (!isOpen(data)) {
          operationsQuery.invalidate(ALL);
          refreshAfterWrite(data.target);
        }
      } catch {
        setOperation({ ...operation });
      }
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [operation]);

  const track = useCallback((next: Operation) => {
    setOperation(next);
    operationsQuery.invalidate(ALL);
  }, []);

  const dismiss = useCallback(() => setOperation(null), []);
  return { operation, track, dismiss };
}

interface Conflict {
  paths: string[];
}

interface EditContextValue {
  resource: Resource;
  etag: string | null;
  writer: Writer | null;
  conflict: Conflict | null;
  operation: Operation | null;
  dismissOperation: () => void;
  /** Applies with `If-Match`; throws `ConflictError` on an etag mismatch. */
  apply: (change: ProposedChange, writer?: Writer) => Promise<WriteResult>;
  /** Drops the conflict and reads the resource again. */
  reload: () => Promise<void>;
  track: (operation: Operation) => void;
  reportConflict: (paths: string[]) => void;
}

const EditContext = createContext<EditContextValue | null>(null);

export function useResourceEdit(): EditContextValue {
  const value = useContext(EditContext);
  if (!value) throw new Error("useResourceEdit outside ResourceEditProvider");
  return value;
}

/**
 * Turns a write's failure into the conflict notice when the etag missed:
 * reads the resource again and names the paths that differ from `base`.
 */
export async function conflictPaths(
  id: string,
  base: { properties: unknown; tags: unknown } | null,
): Promise<string[]> {
  try {
    const latest = await platform.resources.get(id);
    return base ? changedPaths(base, latest.data) : ["created"];
  } catch {
    return [];
  }
}

export function ResourceEditProvider({
  resource,
  etag,
  writer,
  children,
}: {
  resource: Resource;
  etag: string | null;
  writer: Writer | null;
  children: ReactNode;
}) {
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const { operation, track, dismiss } = useTrackedOperation();

  const apply = useCallback(
    async (change: ProposedChange, override?: Writer) => {
      const active = override ?? writer;
      if (!active) throw new Error("Read-only");
      try {
        const result = await active.apply(change, etag);
        if (result.kind === "accepted") {
          track(result.operation);
        } else if (result.resource && result.resource.id === resource.id) {
          resourceQuery.prime(resource.id, {
            data: result.resource,
            etag: result.etag,
          });
        }
        refreshAfterWrite(resource.id);
        return result;
      } catch (error) {
        if (isEtagMismatch(error)) {
          const paths = await conflictPaths(resource.id, resource);
          setConflict({ paths });
          throw new ConflictError(paths);
        }
        throw error;
      }
    },
    [writer, etag, resource, track],
  );

  const reload = useCallback(async () => {
    setConflict(null);
    await resourceQuery.load(resource.id, true);
  }, [resource.id]);

  const reportConflict = useCallback(
    (paths: string[]) => setConflict({ paths }),
    [],
  );

  return (
    <EditContext.Provider
      value={{
        resource,
        etag,
        writer,
        conflict,
        operation,
        dismissOperation: dismiss,
        apply,
        reload,
        track,
        reportConflict,
      }}
    >
      {children}
    </EditContext.Provider>
  );
}

export type PlanState =
  | { status: "idle" }
  | { status: "planning" }
  | { status: "ready"; plan: Plan }
  | { status: "error"; message: string };

/**
 * Runs the writer's what-if for `change` after a pause in typing, so the diff
 * is ready before Apply. A newer change discards an older answer; null clears.
 */
export function usePlan(
  writer: Writer | null,
  change: ProposedChange | null,
): PlanState {
  const [state, setState] = useState<PlanState>({ status: "idle" });
  const sequence = useRef(0);
  const key = change === null ? null : stableJson(change);
  const latest = useRef(change);
  useEffect(() => {
    latest.current = change;
  });

  useEffect(() => {
    sequence.current += 1;
    const current = sequence.current;
    const proposed = latest.current;
    if (key === null || proposed === null || !writer) {
      setState({ status: "idle" });
      return;
    }
    setState({ status: "planning" });
    const timer = setTimeout(async () => {
      try {
        const plan = await writer.plan(proposed);
        if (sequence.current === current) setState({ status: "ready", plan });
      } catch (error) {
        if (sequence.current === current) {
          setState({ status: "error", message: errorMessage(error) });
        }
      }
    }, PLAN_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [key, writer]);

  return state;
}
