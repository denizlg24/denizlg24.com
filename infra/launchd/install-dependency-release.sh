#!/usr/bin/env bash
# Installs scripts/ci/dependency-release.ts as a launchd job on the owner's Mac,
# every 10 minutes. Run it again after changing the script. It runs from a copy
# because launchd may not read ~/Desktop.
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
label=com.denizlg24.dependency-release
home="$HOME/.local/share/dependency-release"
plist="$HOME/Library/LaunchAgents/$label.plist"

mkdir -p "$home" "$HOME/Library/Logs"
install -m 0644 "$root/scripts/ci/dependency-release.ts" "$home/dependency-release.ts"

cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(command -v bun)</string>
    <string>$home/dependency-release.ts</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$(dirname "$(command -v gh)"):/usr/bin:/bin</string></dict>
  <key>WorkingDirectory</key><string>$home</string>
  <key>StartInterval</key><integer>600</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/dependency-release.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/dependency-release.log</string>
</dict>
</plist>
PLIST
plutil -lint -s "$plist"
launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$plist"
echo "$label installed; log in ~/Library/Logs/dependency-release.log"
