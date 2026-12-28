FROM oven/bun:1.4.4-alpine AS prune
WORKDIR /workspace
RUN bun add --global turbo@2.11.9
COPY . .
RUN turbo prune sobra --docker

FROM oven/bun:1.4.4-alpine AS dependencies
WORKDIR /workspace
COPY --from=prune /workspace/out/json/ ./
RUN --mount=type=cache,id=forge-bun-install,target=/root/.bun/install/cache,sharing=locked \
  bun install --frozen-lockfile --ignore-scripts

FROM dependencies AS build
COPY --from=prune /workspace/out/full/ ./
# @denizlg24/auth resolves to its compiled dist/, which the context never carries.
RUN bun run --cwd packages/auth-sdk build
RUN --mount=type=secret,id=forge-env,required=false \
  --mount=type=cache,id=forge-next-sobra,target=/workspace/apps/sobra/.next/cache,sharing=locked \
  if [ -f /run/secrets/forge-env ]; then set -a; . /run/secrets/forge-env; set +a; fi; \
  bun run --cwd apps/sobra build

FROM node:24-alpine AS runtime
WORKDIR /app

ENV HOSTNAME=0.0.0.0
ENV NODE_ENV=production
ENV PORT=3018

COPY --from=build --chown=node:node /workspace/apps/sobra/.next/standalone ./
COPY --from=build --chown=node:node /workspace/apps/sobra/.next/static ./apps/sobra/.next/static
COPY --from=build --chown=node:node /workspace/apps/sobra/public ./apps/sobra/public

USER node
EXPOSE 3018
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3018/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "apps/sobra/server.js"]
