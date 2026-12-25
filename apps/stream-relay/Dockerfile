FROM oven/bun:1.4.4-alpine AS prune
WORKDIR /workspace
RUN bun add --global turbo@2.11.9
COPY . .
RUN turbo prune stream-relay --docker

FROM oven/bun:1.4.4-alpine AS dependencies
WORKDIR /workspace
COPY --from=prune /workspace/out/json/ ./
RUN bun install --production --frozen-lockfile --ignore-scripts
COPY --from=prune /workspace/out/full/ ./

FROM oven/bun:1.4.4 AS runtime
RUN apt-get update \
  && apt-get install -y --no-install-recommends chromium chromium-sandbox ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /workspace
COPY --from=dependencies --chown=bun:bun /workspace/ ./
USER bun
ENV STREAM_RELAY_HOST=0.0.0.0
ENV STREAM_RELAY_CHROMIUM_PATH=/usr/bin/chromium
ENV PORT=3012
EXPOSE 3012
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["bun", "apps/stream-relay/src/index.ts"]
