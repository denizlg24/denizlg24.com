//go:build unix

package drive_test

import (
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"github.com/denizlg24/recovery-drive/internal/drive"
	"golang.org/x/crypto/ssh"
)

func TestOpenRejectsAMarkerThatIsASymlinkToAValidMarker(t *testing.T) {
	s := newSigner(t)
	elsewhere := enrolledRoot(t, s, "recovery-test")
	root := t.TempDir()
	if err := os.Symlink(filepath.Join(elsewhere, drive.MarkerFile), filepath.Join(root, drive.MarkerFile)); err != nil {
		t.Fatal(err)
	}
	if _, err := drive.Open(root, []ssh.PublicKey{s.pub}); err == nil {
		t.Fatal("Open followed a symlinked marker and succeeded")
	}
}

func TestOpenRejectsAMarkerThatIsAFIFOWithoutBlocking(t *testing.T) {
	s := newSigner(t)
	root := t.TempDir()
	if err := syscall.Mkfifo(filepath.Join(root, drive.MarkerFile), 0o600); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := drive.Open(root, []ssh.PublicKey{s.pub})
		done <- err
	}()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("Open succeeded with a FIFO as the marker")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Open blocked for 5s on a FIFO marker")
	}
}
