//go:build darwin

package platform

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
)

func CandidateRoots() []string {
	entries, err := os.ReadDir("/Volumes")
	if err != nil {
		return nil
	}
	roots := make([]string, 0, len(entries))
	for _, e := range entries {
		roots = append(roots, filepath.Join("/Volumes", e.Name()))
	}
	return roots
}

// DiskHealth reports diskutil's SMART status for the disk holding root:
// "Verified", "Failing", or "" when the enclosure does not pass SMART through,
// which is the norm for USB drives.
func DiskHealth(root string) string {
	out, err := output("diskutil", "info", root)
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(out, "\n") {
		key, value, ok := strings.Cut(strings.TrimSpace(line), ":")
		if ok && strings.TrimSpace(key) == "SMART Status" {
			value = strings.TrimSpace(value)
			if value == "Not Supported" {
				return ""
			}
			return value
		}
	}
	return ""
}

func Eject(root string) error {
	_, err := output("diskutil", "eject", root)
	return err
}

func CopyToClipboard(text string) error {
	return pipe(text, "pbcopy")
}

func LogDir() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, "Library", "Logs", "Recovery Drive")
}

// SleepInhibitor keeps the Mac awake with caffeinate -i, tied to this
// process so a crash can never leave the machine unable to sleep.
type SleepInhibitor struct {
	mu  sync.Mutex
	cmd *exec.Cmd
}

func (s *SleepInhibitor) Hold() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cmd != nil {
		return
	}
	cmd := exec.Command("caffeinate", "-i", "-w", itoa(os.Getpid()))
	if err := cmd.Start(); err != nil {
		return
	}
	s.cmd = cmd
	go func() { _ = cmd.Wait() }()
}

func (s *SleepInhibitor) Release() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cmd == nil {
		return
	}
	_ = s.cmd.Process.Kill()
	s.cmd = nil
}
