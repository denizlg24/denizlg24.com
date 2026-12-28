import { syncNow } from "@/lib/api/accounts";
import { attended, route } from "@/lib/session";

export const POST = route(({ member, request }) =>
  syncNow(member, attended(request)),
);
