# node:sqlite backs preview workspaces, so `next build` (which collects page
# data) runs under node, with bun only as the installer.
FROM node:24-alpine AS dependencies
WORKDIR /workspace
COPY --from=oven/bun:1.4.4-alpine /usr/local/bin/bun /usr/local/bin/bun

COPY --parents package.json bun.lock apps/*/package.json apps/nutrition/frontend/package.json packages/*/package.json ./
# turbo prune emits a lockfile bun rejects for this app (tailwindcss goes missing),
# so the install filters the real lockfile instead.
RUN --mount=type=cache,id=forge-bun-install,target=/root/.bun/install/cache,sharing=locked \
  bun install --frozen-lockfile --ignore-scripts --filter stockwatcher

FROM dependencies AS build
ENV NEXT_TELEMETRY_DISABLED=1
COPY apps/stockwatcher apps/stockwatcher
RUN --mount=type=cache,id=forge-next-stockwatcher,target=/workspace/apps/stockwatcher/.next/cache,sharing=locked \
  bun run --cwd apps/stockwatcher build

# Preview only. Run the new relay datasets on loopback until the shared relay ships.
COPY apps/markets-relay/src/data ./apps/stockwatcher/preview-relay
RUN bun build apps/stockwatcher/preview-relay/preview.js --target=bun --outfile=/tmp/relay.js

FROM node:24-alpine AS runtime
COPY --from=build /usr/local/bin/bun /usr/local/bin/bun
COPY --from=build /tmp/relay.js /app/relay.js
WORKDIR /app

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    STOCKWATCHER_DB_PATH=/app/data/stockwatcher.sqlite \
    ALERT_MONITOR=1

RUN mkdir -p /app/data /app/apps/stockwatcher/.next/cache && chown -R node:node /app
COPY --from=build --chown=node:node /workspace/apps/stockwatcher/.next/standalone ./
COPY --from=build --chown=node:node /workspace/apps/stockwatcher/.next/static ./apps/stockwatcher/.next/static
COPY --from=build --chown=node:node /workspace/apps/stockwatcher/public ./apps/stockwatcher/public

USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=8s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["sh", "-c", "bun /app/relay.js & exec node apps/stockwatcher/server.js"]
