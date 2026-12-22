#!/usr/bin/env bash
# Builds "Recovery Drive.app" (universal) into OUT. Signs it when
# SIGNING_IDENTITY is set; notarizing is the release workflow's job.
set -Eeuo pipefail
cd "$(dirname "$0")/.."
version="$(tr -d '[:space:]' < VERSION)"
out="${1:-dist}"
app="$out/Recovery Drive.app"
rm -rf "$app" && mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
for arch in arm64 amd64; do
  CGO_ENABLED=1 GOOS=darwin GOARCH="$arch" \
    go build -trimpath -ldflags "-s -w -X main.version=$version" -o "$out/recovery-drive-$arch" .
done
lipo -create -output "$app/Contents/MacOS/recovery-drive" "$out/recovery-drive-arm64" "$out/recovery-drive-amd64"
rm -f "$out/recovery-drive-arm64" "$out/recovery-drive-amd64"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.denizlg24.recovery-drive</string>
  <key>CFBundleName</key><string>Recovery Drive</string>
  <key>CFBundleDisplayName</key><string>Recovery Drive</string>
  <key>CFBundleExecutable</key><string>recovery-drive</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>NSRemovableVolumesUsageDescription</key><string>Recovery Drive looks for the backup drive when it is plugged in.</string>
</dict>
</plist>
PLIST
if [[ -n "${SIGNING_IDENTITY:-}" ]]; then
  codesign --force --options runtime --timestamp \
    ${SIGNING_KEYCHAIN:+--keychain "$SIGNING_KEYCHAIN"} \
    --sign "$SIGNING_IDENTITY" "$app"
fi
echo "$app"
