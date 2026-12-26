#!/usr/bin/env bash
# Keeps the IB Gateway logged in without anyone at its window: types the
# authenticator code when it is asked for, and starts the gateway again after
# it steps aside for a session the owner opened elsewhere.
set -uo pipefail

LOGIN_LIMIT=300
RETRY_FIRST=600
RETRY_MAX=3600
REFUSED_MAX=3

export DISPLAY=:1
secret="$(tr -d '[:space:]-' <<<"${IBKR_TOTP_SECRET:-}" | tr '[:lower:]' '[:upper:]')"
# The gateway and its children have no use for it.
unset IBKR_TOTP_SECRET

say() { echo "[supervise] $*"; }

if [[ -n "$secret" ]] && ! oathtool --totp -b - <<<"$secret" >/dev/null 2>&1; then
  say "IBKR_TOTP_SECRET is not a base32 secret; not logging in."
  exec sleep infinity
fi

# Port 4001 (0x0FA1) in the LISTEN state. Read rather than connected to: the
# gateway treats every connection as an API client.
logged_in() { grep -qE ':0FA1 [0-9A-F]+:0000 0A ' /proc/net/tcp /proc/net/tcp6 2>/dev/null; }

code_window() {
  xdotool search --onlyvisible --name '^Second Factor Authentication$' 2>/dev/null | tail -1
}

type_code() {
  local window="$1" left X Y WIDTH HEIGHT
  # A code about to expire could be refused on arrival.
  left=$((30 - $(date +%s) % 30))
  ((left > 6)) || sleep $((left + 1))
  eval "$(xdotool getwindowgeometry --shell "$window" | grep -E '^(X|Y|WIDTH|HEIGHT)=[0-9]+$')"
  xdotool mousemove $((X + WIDTH / 2)) $((Y + HEIGHT / 2)) click 1 key ctrl+a
  oathtool --totp -b - <<<"$secret" | tr -d '\n' | xdotool type --delay 60 --file -
  xdotool key Return
}

gateway=
stop_gateway() {
  [[ -n "$gateway" ]] && kill -TERM "$gateway" 2>/dev/null && wait "$gateway" 2>/dev/null
  gateway=
  pkill java
  pkill -f run_socat.sh
  pkill socat
  pkill Xvfb
  sleep 2
}
trap 'stop_gateway; exit 0' TERM INT

refused=0
retry=$RETRY_FIRST
while true; do
  /home/ibgateway/scripts/run.sh &
  gateway=$!
  was_in=false
  typed=
  since=$SECONDS

  while kill -0 "$gateway" 2>/dev/null; do
    if logged_in; then
      $was_in || say "Logged in."
      was_in=true
      typed=
      since=$SECONDS
      refused=0
      retry=$RETRY_FIRST
    else
      was_in=false
      window="$(code_window)"
      if [[ -n "$window" && "$window" != "$typed" ]]; then
        if [[ -z "$secret" ]]; then
          say "A code is needed and IBKR_TOTP_SECRET is not set."
        else
          say "Entering a code."
          type_code "$window"
        fi
        typed="$window"
        since=$SECONDS
      fi
      if ((SECONDS - since > LOGIN_LIMIT)); then
        # A gateway that is refused stays open; one that steps aside exits.
        if [[ -n "$typed" ]]; then
          refused=$((refused + 1))
          say "The code was not accepted ($refused of $REFUSED_MAX)."
        else
          say "No login within $LOGIN_LIMIT seconds."
        fi
        break
      fi
    fi
    sleep 2
  done
  stop_gateway

  if ((refused >= REFUSED_MAX)); then
    say "Giving up so the account is not locked. Fix the login, then restart this container."
    sleep infinity &
    wait $!
  fi
  say "Trying again in $((retry / 60)) minutes: not logged in, or the login is in use elsewhere."
  sleep "$retry" &
  wait $!
  retry=$((retry * 2 > RETRY_MAX ? RETRY_MAX : retry * 2))
done
