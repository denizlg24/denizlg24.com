#!/usr/bin/env bash
# Installs the local LLM on the Forge host. Run as root from a directory that
# holds `infra/`. Downloads the weights when they are missing.
#
#   install-llm.sh STAGE_DIR
set -Eeuo pipefail

stage="${1:?usage: install-llm.sh STAGE_DIR}"
((EUID == 0)) || { echo "run as root" >&2; exit 1; }

app=/opt/llm
models=/mnt/models
keys=/etc/forge/llm/api-keys
scrape_key=/etc/forge/observability/prometheus/llm-api-key
file=infra/compose/docker-compose.llm.yml
source=https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/3260a77d6f04ad2a5b227b1915b6a1d148140fad/UD-IQ4_XS

[[ -f "$stage/$file" ]] || { echo "nothing staged at $stage" >&2; exit 1; }
mountpoint -q "$models" || { echo "$models is not mounted" >&2; exit 1; }
nvidia-smi -L >/dev/null || { echo "the NVIDIA driver is not loaded" >&2; exit 1; }

install -d -m 0755 "$models/qwen4"
while read -r sum path; do
  [[ ! -f "$models/$path" ]] || continue
  curl -fL --retry 20 --retry-all-errors -C - --limit-rate 9M \
    -o "$models/$path.part" "$source/${path##*/}"
  echo "$sum  $models/$path.part" | sha256sum -c -
  mv "$models/$path.part" "$models/$path"
done < "$stage/infra/llm/models.sha256"

# One key per line, a `#` line naming each. Read by llama-server at start.
install -d -m 0700 "${keys%/*}"
if [[ ! -s "$keys" ]]; then
  (
    umask 077
    for name in owner prometheus; do
      printf '# %s\nllm-%s\n' "$name" "$(openssl rand -hex 24)"
    done > "$keys"
  )
fi
awk '/^# prometheus$/ { getline; printf "%s", $0 }' "$keys" |
  install -o 65534 -g 65534 -m 0400 /dev/stdin "$scrape_key"
[[ -s "$scrape_key" ]] || { echo "no prometheus key in $keys" >&2; exit 1; }

compose() {
  local root="$1"
  shift
  docker compose -f "$root/$file" "$@"
}
compose "$stage" config -q
compose "$stage" pull -q

install -m 0644 "$stage/infra/systemd/llm.slice" /etc/systemd/system/llm.slice
systemctl daemon-reload

rm -rf "$app.previous"
[[ ! -d "$app" ]] || mv "$app" "$app.previous"
install -d -m 0755 "$app/infra/compose"
install -m 0644 "$stage/$file" "$app/$file"

# Loading the weights from the SSD takes about 80 seconds.
if ! compose "$app" up -d --force-recreate --wait --wait-timeout 300; then
  compose "$app" logs --tail 30 >&2 || true
  compose "$app" down || true
  if [[ -d "$app.previous" ]]; then
    echo "going back to the previous release" >&2
    rm -rf "$app"
    mv "$app.previous" "$app"
    compose "$app" up -d --wait --wait-timeout 300
  fi
  exit 1
fi

tailscale serve --bg --https=443 http://127.0.0.1:8090 >/dev/null
echo "the model is up"
