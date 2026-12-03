//go:build linux

package platform

import (
	"fmt"
	"os"
	"path/filepath"

	"golang.org/x/sys/unix"
)

func EnsureAutostart(string) (bool, error) { return false, nil }

func SingleInstance() (func(), error) {
	if err := os.MkdirAll(LogDir(), 0o700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(filepath.Join(LogDir(), "instance.lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		f.Close()
		return nil, fmt.Errorf("another copy of Recovery Drive is already running")
	}
	return func() { f.Close() }, nil
}
