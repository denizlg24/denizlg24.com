export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || !process.env.PRINT_DATABASE_URL)
    return;
  const { startWorker } = await import("./lib/jobs/worker");
  startWorker();
}
