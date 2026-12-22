//go:build darwin

package platform

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/unix"
)

const launchAgentLabel = "com.denizlg24.recovery-drive"

// EnsureAutostart writes a per-user LaunchAgent pointing at the running
// executable, so the app starts at every login without admin rights. It only
// acts for an app bundle, never for a binary run from a terminal.
func EnsureAutostart(exe string) (bool, error) {
	if !strings.Contains(exe, ".app/Contents/MacOS/") {
		return false, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return false, err
	}
	dir := filepath.Join(home, "Library", "LaunchAgents")
	path := filepath.Join(dir, launchAgentLabel+".plist")
	want := []byte(fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>%s</string>
  <key>ProgramArguments</key><array><string>%s</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
`, launchAgentLabel, xmlEscape(exe)))
	if have, err := os.ReadFile(path); err == nil && bytes.Equal(have, want) {
		return false, nil
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return false, err
	}
	return true, os.WriteFile(path, want, 0o644)
}

func xmlEscape(s string) string {
	var b bytes.Buffer
	for _, r := range s {
		switch r {
		case '&':
			b.WriteString("&amp;")
		case '<':
			b.WriteString("&lt;")
		case '>':
			b.WriteString("&gt;")
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// SingleInstance holds an exclusive lock for the life of the process: two
// copies would fight over the drive's tailnet identity.
func SingleInstance() (func(), error) {
	if err := os.MkdirAll(LogDir(), 0o700); err != nil {
		return nil, err
	}
	return flockInstance(filepath.Join(LogDir(), "instance.lock"))
}

func flockInstance(path string) (func(), error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		f.Close()
		return nil, fmt.Errorf("another copy of Recovery Drive is already running")
	}
	return func() { f.Close() }, nil
}
