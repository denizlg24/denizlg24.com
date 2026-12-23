# A disposable Forge host for test_backup_restic_locks.py: real restic (the
# Ubuntu 24.04 package production runs, and a current release), with the tools
# that would reach the network or the engine replaced from bin/.
FROM ubuntu:24.04
ARG RESTIC_VERSION=0.19.1
RUN apt-get update -qq \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
    acl attr bzip2 ca-certificates curl git jq openssh-client python3 restic zstd >/dev/null \
  && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
  case "$(dpkg --print-architecture)" in \
    amd64) sum=f415415624dcc452f2a02b8c33641791a8c6d6d3b65bbb3543fcf9a25151585c ;; \
    arm64) sum=a5f64aaab53d51e311fa3829124c5b703f2d14cf187d8640b6be3b2b49376465 ;; \
  esac; \
  curl -fsSL -o /tmp/restic.bz2 "https://github.com/restic/restic/releases/download/v${RESTIC_VERSION}/restic_${RESTIC_VERSION}_linux_$(dpkg --print-architecture).bz2"; \
  echo "$sum  /tmp/restic.bz2" | sha256sum -c -; \
  mkdir -p /opt/restic; \
  bunzip2 -c /tmp/restic.bz2 > /opt/restic/current; \
  chmod 0755 /opt/restic/current; \
  rm /tmp/restic.bz2; \
  mv /usr/bin/restic /opt/restic/ubuntu
RUN groupadd -r deniz-dr \
  && install -d -m 0700 /etc/deniz-dr /etc/forge /var/lib/deniz-dr \
  && install -d /srv/forge/caddy /etc/cloudflared /hooks \
  && touch /etc/systemd/system/forge-agent.service /etc/systemd/system/forge-buildkit.service \
    /etc/systemd/system/forge-caddy.service /usr/local/bin/forge-agent \
  && printf 'fixture-password\n' > /etc/deniz-dr/forge-restic-password \
  && ssh-keygen -q -t ed25519 -N '' -f /etc/deniz-dr/forge-signing-key \
  && printf '%s\n' \
    'CONTROL_PLANE_URL=https://control-plane.invalid' \
    'AGENT_TOKEN=0123456789abcdef0123456789abcdef0123456789abcdef' > /etc/forge/agent.env \
  && printf '%s\n' \
    'DR_HOST_ENV_FILE=/etc/deniz-dr/forge.env' \
    'DR_RESTIC_PASSWORD_FILE=/etc/deniz-dr/forge-restic-password' \
    'DR_SIGNING_KEY=/etc/deniz-dr/forge-signing-key' \
    'DR_ACTIVE_SITE_RECORD=_active-site-forge.denizlg24.com' \
    'DR_ACTIVE_SITE_VALUE=home' \
    'DR_FORGE_AGENT_ENV=/etc/forge/agent.env' \
    'DR_GIT_REVISION=0000000000000000000000000000000000000000' > /etc/deniz-dr/forge.env \
  && chmod 0600 /etc/deniz-dr/* /etc/forge/*
COPY bin/ /usr/local/sbin/
# Long enough for one test; an interrupted run cleans up after itself.
CMD ["sleep", "300"]
