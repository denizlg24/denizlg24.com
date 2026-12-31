import { indicators, sectorGroups } from "./alt/indicators";

Bun.serve({
  hostname: "127.0.0.1",
  port: 3124,
  idleTimeout: 45,
  async fetch(request) {
    const url = new URL(request.url);
    const fn =
      url.pathname === "/market.indicators" ? indicators : sectorGroups;
    try {
      return Response.json(await fn(url.searchParams));
    } catch {
      return Response.json(
        { detail: "Preview data unavailable" },
        { status: 502 },
      );
    }
  },
});
