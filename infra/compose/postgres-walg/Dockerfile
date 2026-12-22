# The live postgres image plus the WAL-G release binary. The base stays alpine
# on purpose: the Pi's data directory was initialised under musl, and its text
# indexes depend on that collation, so moving to a Debian image would silently
# corrupt them. WAL-G publishes glibc builds only; gcompat runs the 22.04 build,
# and `infra/dr/rehearse-pitr` exercises exactly this image end to end.
ARG POSTGRES_IMAGE=postgres:16-alpine
FROM ${POSTGRES_IMAGE}

ARG WALG_VERSION=v3.0.10
# sha256 of wal-g-pg-22.04-<arch>.tar.gz as published on the GitHub release.
ARG WALG_SHA256_AMD64=5dac31ca337fda10a0e22cf722ee751cd64d4b972fb99fe3cedac1f73f5a2fa4
ARG WALG_SHA256_ARM64=d1b720fc1f6f716939fbf29c32b755994dd96a9b374de03cdab607d036bfaea7

RUN set -eu; \
    case "$(uname -m)" in \
      x86_64) arch=amd64; sha="$WALG_SHA256_AMD64" ;; \
      aarch64) arch=aarch64; sha="$WALG_SHA256_ARM64" ;; \
      *) echo "unsupported architecture: $(uname -m)" >&2; exit 1 ;; \
    esac; \
    apk add --no-cache gcompat; \
    apk add --no-cache --virtual .walg-fetch ca-certificates curl; \
    asset="wal-g-pg-22.04-${arch}"; \
    curl -fsSL -o /tmp/walg.tar.gz \
      "https://github.com/wal-g/wal-g/releases/download/${WALG_VERSION}/${asset}.tar.gz"; \
    echo "${sha}  /tmp/walg.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/walg.tar.gz -C /tmp; \
    install -m 0755 "/tmp/${asset}" /usr/local/bin/wal-g; \
    rm -f /tmp/walg.tar.gz "/tmp/${asset}"; \
    apk del .walg-fetch; \
    wal-g --version
