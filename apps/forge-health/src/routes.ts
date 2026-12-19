import type { ForgeHealth } from "@repo/schemas/cloud";
import { Hono } from "hono";

export function createHealthApp(readSnapshot: () => ForgeHealth): Hono {
  const app = new Hono();

  // Never calls out: the whole point of this process is that this route cannot
  // be slowed by whatever it is reporting on.
  app.get("/healthz", (context) => {
    const snapshot = readSnapshot();
    return context.json(snapshot, snapshot.status === "down" ? 503 : 200);
  });

  return app;
}
