//go:build linux

package platform

import (
	"os"
	"path/filepath"
)

// Linux is a development target only; the shipped app runs on macOS and
// Windows. Forge reads a locally attached drive through recover --source
// local-drive, not through this app.
func CandidateRoots() []string {
	var roots []string
	for _, pattern := range []string{"/media/*/*", "/run/media/*/*", "/mnt/*"} {
		matches, _ := filepath.Glob(pattern)
		roots = append(roots, matches...)
	}
	return roots
}

func DiskHealth(string) string { return "" }

func Eject(root string) error {
	_, err := output("umount", root)
	return err
}

func CopyToClipboard(text string) error {
	return pipe(text, "xclip", "-selection", "clipboard")
}

func LogDir() string {
	dir, _ := os.UserCacheDir()
	return filepath.Join(dir, "recovery-drive")
}

type SleepInhibitor struct{}

func (*SleepInhibitor) Hold()    {}
func (*SleepInhibitor) Release() {}
