export type ActionResult<T = null> =
  | { ok: true; data: T }
  | {
      ok: false;
      message: string;
      /** The record moved since the page read it; a reload shows how. */
      stale?: boolean;
    };
