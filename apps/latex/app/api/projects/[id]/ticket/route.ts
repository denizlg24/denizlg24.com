import { projectRoute } from "@/lib/http/route";
import { issueTicket } from "@/lib/sync/ticket";

export const GET = projectRoute("view", async (_request, viewer, { id }) =>
  Response.json(
    {
      ticket: issueTicket({
        project: id,
        person: viewer.id,
        name: viewer.name,
      }),
    },
    { headers: { "cache-control": "no-store" } },
  ),
);
