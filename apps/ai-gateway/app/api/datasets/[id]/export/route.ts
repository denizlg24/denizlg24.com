import { loadDataset, streamItems } from "@/lib/datasets";
import { ownerRoute, refuse } from "@/lib/route";
import { textStream } from "@/lib/text-stream";

export const GET = ownerRoute<{ id: string }>(async (_request, { id }) => {
  const dataset = await loadDataset(id);
  if (!dataset) return refuse(404, "No such dataset");
  const body = textStream(streamItems(id, 50), (items) =>
    items
      .map(
        ({ messages, variables, expected }) =>
          `${JSON.stringify({ messages, variables, expected })}\n`,
      )
      .join(""),
  );
  return new Response(body, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Content-Disposition": `attachment; filename="${dataset.name}.jsonl"`,
      "Cache-Control": "no-store",
    },
  });
});
