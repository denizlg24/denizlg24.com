import { ownerRoute } from "@/lib/route";
import { textStream } from "@/lib/text-stream";
import { csvHeader, csvLine } from "@/lib/trace-export";
import { loadPayloads, streamTraces } from "@/lib/traces";

/** The current filter, a batch at a time: `csv`, `jsonl`, or `full` (jsonl with bodies). */
export const GET = ownerRoute(async (request) => {
  const params = new URL(request.url).searchParams;
  const format = params.get("format");
  const full = format === "full";
  const csv = !full && format !== "jsonl";
  const body = textStream(
    streamTraces(params, Date.now(), full ? 25 : 1000),
    async (rows) => {
      if (csv) return rows.map(csvLine).join("");
      const payloads = full
        ? await loadPayloads(rows.map((row) => row.id))
        : null;
      return rows
        .map((row) => {
          const line = {
            ...row,
            startedAt: new Date(row.startedAt).toISOString(),
          };
          const payload = payloads?.get(row.id);
          return `${JSON.stringify(
            payload
              ? {
                  ...line,
                  request: payload.request,
                  response: payload.response,
                }
              : line,
          )}\n`;
        })
        .join("");
    },
    csv ? csvHeader : "",
  );
  const day = new Date().toISOString().slice(0, 10);
  return new Response(body, {
    headers: {
      "Content-Type": csv
        ? "text/csv; charset=utf-8"
        : "application/x-ndjson; charset=utf-8",
      "Content-Disposition": `attachment; filename="traces-${day}.${csv ? "csv" : "jsonl"}"`,
      "Cache-Control": "no-store",
    },
  });
});
