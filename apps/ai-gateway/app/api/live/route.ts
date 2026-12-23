import { loadGatewayState } from "@/lib/gateway";
import { json, ownerRoute, refuse } from "@/lib/route";

export const GET = ownerRoute(async () => {
  const state = await loadGatewayState();
  return state ? json(state) : refuse(502, "The gateway did not answer");
});
