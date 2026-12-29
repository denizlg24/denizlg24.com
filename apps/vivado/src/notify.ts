import type { VivadoJobFinishedEvent } from "@repo/schemas/cloud";

const ATTEMPTS = 5;

/** Tells the API a job ended. It decides what is worth a notification. */
export function createNotifier(
  target: { url: string; token: string },
  log: (message: string, error: unknown) => void,
): (event: VivadoJobFinishedEvent) => Promise<void> {
  return async (event) => {
    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
      try {
        const response = await fetch(target.url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${target.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(event),
          signal: AbortSignal.timeout(15_000),
        });
        if (response.ok) return;
        throw new Error(`HTTP ${response.status}`);
      } catch (error) {
        if (attempt === ATTEMPTS) log("notification not delivered", error);
        else await Bun.sleep(2_000 * 2 ** attempt);
      }
    }
  };
}
