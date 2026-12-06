package drive_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/denizlg24/recovery-drive/internal/drive"
	"golang.org/x/crypto/ssh"
)

const markerLimit = 64 << 10

func paddedMarker(t *testing.T, s signer, size int) []byte {
	t.Helper()
	b, err := json.Marshal(signedMarker(t, s, drive.MarkerNamespace, payloadBytes(t, drive.Identity{Version: 1, DriveID: "recovery-test", EnrolledAt: enrolledAt})))
	if err != nil {
		t.Fatal(err)
	}
	if len(b) > size {
		t.Fatalf("signed marker is already %d bytes, cannot pad to %d", len(b), size)
	}
	return append(b, bytes.Repeat([]byte(" "), size-len(b))...)
}

func TestOpenAcceptsAValidMarkerPaddedToExactly64KiB(t *testing.T) {
	s := newSigner(t)
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, drive.MarkerFile), paddedMarker(t, s, markerLimit), 0o600); err != nil {
		t.Fatal(err)
	}
	d, err := drive.Open(root, []ssh.PublicKey{s.pub})
	if err != nil {
		t.Fatalf("Open of a valid 64 KiB marker: %v", err)
	}
	if d.Identity.DriveID != "recovery-test" {
		t.Fatalf("DriveID = %q, want recovery-test", d.Identity.DriveID)
	}
}

func TestOpenRejectsAMarkerLargerThan64KiB(t *testing.T) {
	s := newSigner(t)
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, drive.MarkerFile), paddedMarker(t, s, markerLimit+1), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := drive.Open(root, []ssh.PublicKey{s.pub})
	expectRejected(t, err)
}

func TestOpenRejectsAMarkerThatIsADirectory(t *testing.T) {
	s := newSigner(t)
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, drive.MarkerFile), 0o700); err != nil {
		t.Fatal(err)
	}
	if _, err := drive.Open(root, []ssh.PublicKey{s.pub}); err == nil {
		t.Fatal("Open succeeded with a directory as the marker")
	}
}

func TestSpentGrantsRoundTrip(t *testing.T) {
	d := openValid(t)
	if err := os.MkdirAll(filepath.Dir(d.ConfigPath()), 0o700); err != nil {
		t.Fatal(err)
	}
	want := map[string]bool{
		"0123456789abcdef0123456789abcdef": true,
		"fedcba9876543210fedcba9876543210": true,
		"nonce-three":                      true,
	}
	if err := d.SaveSpentGrants(want); err != nil {
		t.Fatalf("SaveSpentGrants: %v", err)
	}
	if got := d.LoadSpentGrants(); !reflect.DeepEqual(got, want) {
		t.Fatalf("LoadSpentGrants() = %v, want %v", got, want)
	}
	if _, err := os.Stat(filepath.Join(d.Root, ".recovery-drive", "spent-grants.json")); err != nil {
		t.Fatalf("spent grants not stored at .recovery-drive/spent-grants.json: %v", err)
	}
}

func TestSpentGrantsSaveReplacesThePreviousSet(t *testing.T) {
	d := openValid(t)
	if err := os.MkdirAll(filepath.Dir(d.ConfigPath()), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := d.SaveSpentGrants(map[string]bool{"a": true, "b": true}); err != nil {
		t.Fatal(err)
	}
	want := map[string]bool{"a": true, "b": true, "c": true}
	if err := d.SaveSpentGrants(want); err != nil {
		t.Fatal(err)
	}
	if got := d.LoadSpentGrants(); !reflect.DeepEqual(got, want) {
		t.Fatalf("LoadSpentGrants() = %v, want %v", got, want)
	}
}

func TestSpentGrantsMissingFileMeansNothingSpent(t *testing.T) {
	d := openValid(t)
	if got := d.LoadSpentGrants(); len(got) != 0 {
		t.Fatalf("LoadSpentGrants() on a fresh drive = %v, want empty", got)
	}
}

func TestSpentGrantsCorruptFileMeansNothingSpent(t *testing.T) {
	d := openValid(t)
	path := filepath.Join(d.Root, ".recovery-drive", "spent-grants.json")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("{\"abc\": tru"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := d.LoadSpentGrants(); len(got) != 0 {
		t.Fatalf("LoadSpentGrants() with a corrupt file = %v, want empty", got)
	}
}

func TestOpenStillReportsErrNoMarkerWhenTheMarkerIsAbsent(t *testing.T) {
	s := newSigner(t)
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "unrelated"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := drive.Open(root, []ssh.PublicKey{s.pub})
	if !errors.Is(err, drive.ErrNoMarker) {
		t.Fatalf("expected ErrNoMarker, got %v", err)
	}
}
