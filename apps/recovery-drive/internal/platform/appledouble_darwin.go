//go:build darwin

package platform

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// macOS stamps every file a process creates with com.apple.provenance, which
// cannot be removed, and on exFAT stores it in a "._name" AppleDouble file
// beside the original. In a restic repository those land in listings next to
// real objects and outlive the objects a prune deletes, so they are dropped:
// losing the attribute is harmless.

func DropAppleDouble(path string) {
	_ = os.Remove(filepath.Join(filepath.Dir(path), "._"+filepath.Base(path)))
}

func SweepAppleDouble(root string) int {
	removed := 0
	_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if !d.IsDir() && strings.HasPrefix(d.Name(), "._") && os.Remove(path) == nil {
			removed++
		}
		return nil
	})
	return removed
}
