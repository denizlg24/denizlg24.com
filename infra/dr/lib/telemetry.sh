#!/usr/bin/env bash
# Structured non-secret evidence; the status agent reads this prefix only.
dr_phase() {
  jq -cn --arg phase "$1" '{phase:$phase}' | sed 's/^/DR_STATUS /'
}

dr_metrics() {
  jq -c . | sed 's/^/DR_STATUS /'
}

# Prometheus textfile-collector output for node_exporter (plan 038
# observability). Best effort: a host without the collector directory skips it,
# and a failed write never fails the job it describes.
dr_textfile() {
  local name="$1" dir="${DR_TEXTFILE_DIR:-/var/lib/observability/textfile}" tmp
  [[ -d "$dir" && -w "$dir" ]] || { cat >/dev/null; return 0; }
  tmp="$(mktemp "$dir/.${name}.XXXXXX")" || { cat >/dev/null; return 0; }
  if cat >"$tmp" && chmod 0644 "$tmp" && mv -f -- "$tmp" "$dir/${name}.prom"; then
    return 0
  fi
  rm -f -- "$tmp" || true
  return 0
}
