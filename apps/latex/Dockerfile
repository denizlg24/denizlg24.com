FROM oven/bun:1.4.4-alpine AS prune
WORKDIR /workspace
RUN bun add --global turbo@2.11.9
COPY . .
RUN turbo prune latex --docker

# glibc from here on: Tectonic is linked against it, and bun installs the
# platform packages for the libc it runs on.
FROM oven/bun:1.4.4-slim AS dependencies
WORKDIR /workspace
COPY --from=prune /workspace/out/json/ ./
RUN --mount=type=cache,id=forge-bun-install,target=/root/.bun/install/cache,sharing=locked \
  bun install --frozen-lockfile --ignore-scripts

FROM dependencies AS build
COPY --from=prune /workspace/out/full/ ./
# @denizlg24/auth resolves to its compiled dist/, which the context never carries.
RUN bun run --cwd packages/auth-sdk build
RUN --mount=type=secret,id=forge-env,required=false \
  --mount=type=cache,id=forge-next-latex,target=/workspace/apps/latex/.next/cache,sharing=locked \
  if [ -f /run/secrets/forge-env ]; then set -a; . /run/secrets/forge-env; set +a; fi; \
  bun run --cwd apps/latex build
RUN tectonic="$(find /workspace/node_modules -path '*/@node-latex-compiler/bin-linux-x64/bin/tectonic' -print -quit)" \
  && test -n "$tectonic" \
  && cp "$tectonic" /workspace/tectonic
# One file, so fetching the packages again waits for a template to change.
RUN cd apps/latex && bun build scripts/warm-cache.ts --target=node --external node-latex-compiler --outfile /workspace/warm-cache.mjs

# trixie: the Tectonic binary wants glibc 2.39.
FROM node:24-trixie-slim AS engine
RUN apt-get update \
  && apt-get install -y --no-install-recommends libssl3t64 libgraphite2-3 ca-certificates fontconfig-config \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build /workspace/tectonic /usr/local/bin/tectonic

# Fails here when a template no longer typesets.
FROM engine AS packages
COPY --from=build /workspace/warm-cache.mjs /warm/warm-cache.mjs
# Tectonic leaves its format files readable by their owner alone.
RUN node /warm/warm-cache.mjs /packages /usr/local/bin/tectonic \
  && chmod -R a+rX /packages

FROM engine AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3017
ENV LATEX_TECTONIC_PATH=/usr/local/bin/tectonic
ENV LATEX_TECTONIC_CACHE=/opt/tectonic
ENV LATEX_NEXT_SERVER=/app/apps/latex/server.js

# Owned by root: a document must not be able to change what the next one loads.
COPY --from=packages /packages /opt/tectonic
COPY --from=build --chown=node:node /workspace/apps/latex/.next/standalone ./
COPY --from=build --chown=node:node /workspace/apps/latex/.next/static ./apps/latex/.next/static
COPY --from=build --chown=node:node /workspace/apps/latex/public ./apps/latex/public
COPY --from=build --chown=node:node /workspace/apps/latex/dist ./apps/latex/dist

USER node
EXPOSE 3017
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3017/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "apps/latex/dist/server.mjs"]
