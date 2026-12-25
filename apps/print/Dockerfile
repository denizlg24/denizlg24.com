FROM oven/bun:1.4.4-alpine AS prune
WORKDIR /workspace
RUN bun add --global turbo@2.11.9
COPY . .
RUN turbo prune print --docker

FROM oven/bun:1.4.4-alpine AS dependencies
WORKDIR /workspace
COPY --from=prune /workspace/out/json/ ./
RUN --mount=type=cache,id=forge-bun-install,target=/root/.bun/install/cache,sharing=locked \
  bun install --frozen-lockfile --ignore-scripts

FROM dependencies AS build
# The browser asks the drive directly, so its address is compiled in.
ARG NEXT_PUBLIC_CLOUD_API_URL=https://api.denizlg24.com
ENV NEXT_PUBLIC_CLOUD_API_URL=$NEXT_PUBLIC_CLOUD_API_URL
COPY --from=prune /workspace/out/full/ ./
# @denizlg24/auth resolves to its compiled dist/, which the context never carries.
RUN bun run --cwd packages/auth-sdk build
RUN --mount=type=secret,id=forge-env,required=false \
  --mount=type=cache,id=forge-next-print,target=/workspace/apps/print/.next/cache,sharing=locked \
  if [ -f /run/secrets/forge-env ]; then set -a; . /run/secrets/forge-env; set +a; fi; \
  bun run --cwd apps/print build

# Debian, not alpine: LibreOffice and the fonts Office documents expect.
FROM node:24-trixie-slim AS converters
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    fonts-crosextra-caladea fonts-crosextra-carlito fonts-dejavu-core \
    fonts-liberation2 fonts-noto-core \
    ghostscript imagemagick img2pdf libheif-plugin-libde265 \
    libreoffice-calc-nogui libreoffice-impress-nogui libreoffice-writer-nogui \
    poppler-utils qpdf \
  && rm -rf /var/lib/apt/lists/*

# `just print` runs this one: the converters, and printers that write to a folder.
FROM converters AS practice
RUN apt-get update \
  && apt-get install -y --no-install-recommends avahi-daemon cups-ipp-utils dbus \
  && rm -rf /var/lib/apt/lists/*
COPY apps/print/scripts/practice-printers.sh /usr/local/bin/practice-printers
CMD ["practice-printers"]

FROM converters AS runtime
WORKDIR /app

ENV HOSTNAME=0.0.0.0
ENV NODE_ENV=production
ENV PORT=3015

COPY --from=build --chown=node:node /workspace/apps/print/.next/standalone ./
COPY --from=build --chown=node:node /workspace/apps/print/.next/static ./apps/print/.next/static

USER node
EXPOSE 3015
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3015/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "apps/print/server.js"]
