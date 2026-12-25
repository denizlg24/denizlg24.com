FROM oven/bun:1.4.4-alpine AS prune
WORKDIR /workspace
RUN bun add --global turbo@2.11.9
COPY . .
RUN turbo prune site --docker

FROM oven/bun:1.4.4-alpine AS dependencies
WORKDIR /workspace
COPY --from=prune /workspace/out/json/ ./
RUN --mount=type=cache,id=forge-bun-install,target=/root/.bun/install/cache,sharing=locked \
  bun install --frozen-lockfile --ignore-scripts

FROM dependencies AS build
COPY --from=prune /workspace/out/full/ ./
# The kept build cache would also hold the content the last build fetched.
# The pages are rendered from the admin's /api/public/site, so the admin has to
# be up. A build that cannot reach it fails and the running site stays.
RUN --mount=type=secret,id=forge-env,required=false \
  --mount=type=cache,id=forge-next-site,target=/workspace/apps/site/.next/cache,sharing=locked \
  if [ -f /run/secrets/forge-env ]; then set -a; . /run/secrets/forge-env; set +a; fi; \
  rm -rf apps/site/.next/cache/fetch-cache; \
  bun run --cwd apps/site build

FROM node:24-alpine AS runtime
WORKDIR /app

ENV HOSTNAME=0.0.0.0
ENV NODE_ENV=production
ENV PORT=3011

COPY --from=build --chown=node:node /workspace/apps/site/.next/standalone ./
COPY --from=build --chown=node:node /workspace/apps/site/.next/static ./apps/site/.next/static
COPY --from=build --chown=node:node /workspace/apps/site/public ./apps/site/public

USER node
EXPOSE 3011
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3011/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "apps/site/server.js"]
