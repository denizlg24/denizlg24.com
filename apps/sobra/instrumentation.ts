export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || !process.env.SOBRA_DATABASE_URL)
    return;
  const { startWorker } = await import("./lib/worker");
  startWorker();
}
