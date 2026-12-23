#!/bin/bash
# Usage: variants.sh LATENCY_MS SECTIONS VARIANT...  (VARIANT = label:config:extra)
here="$(cd "$(dirname "$0")" && pwd)"
ms=$1 sections=$2
shift 2
for variant in "$@"; do
  IFS=: read -r label config _ <<< "$variant"
  extra=${variant#*:*:}
  "$here/run.sh" up "$config" "$extra"
  "$here/run.sh" latency "$ms"
  python3 "$here/measure.py" "$label-${ms}ms" "$sections"
done
