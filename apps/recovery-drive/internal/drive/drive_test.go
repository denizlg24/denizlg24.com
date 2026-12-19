package drive_test

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/denizlg24/recovery-drive/internal/drive"
	"golang.org/x/crypto/ssh"
)

type signer struct {
	privPath string
	pub      ssh.PublicKey
}

func newSigner(t *testing.T) signer {
	t.Helper()
	priv := filepath.Join(t.TempDir(), "key")
	out, err := exec.Command("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", priv).CombinedOutput()
	if err != nil {
		t.Fatalf("ssh-keygen keygen: %v: %s", err, out)
	}
	line, err := os.ReadFile(priv + ".pub")
	if err != nil {
		t.Fatal(err)
	}
	pub, _, _, _, err := ssh.ParseAuthorizedKey(line)
	if err != nil {
		t.Fatal(err)
	}
	return signer{privPath: priv, pub: pub}
}

func (s signer) sign(t *testing.T, namespace string, message []byte) []byte {
	t.Helper()
	msgPath := filepath.Join(t.TempDir(), "msg")
	if err := os.WriteFile(msgPath, message, 0o600); err != nil {
		t.Fatal(err)
	}
	out, err := exec.Command("ssh-keygen", "-Y", "sign", "-f", s.privPath, "-n", namespace, msgPath).CombinedOutput()
	if err != nil {
		t.Fatalf("ssh-keygen sign: %v: %s", err, out)
	}
	sig, err := os.ReadFile(msgPath + ".sig")
	if err != nil {
		t.Fatal(err)
	}
	return sig
}

type marker struct {
	Payload   string `json:"payload"`
	Signature string `json:"signature"`
}

var enrolledAt = time.Date(2026, 11, 30, 18, 4, 5, 0, time.UTC)

func payloadBytes(t *testing.T, id drive.Identity) []byte {
	t.Helper()
	b, err := json.Marshal(id)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func writeMarkerFile(t *testing.T, root string, m marker) {
	t.Helper()
	b, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, drive.MarkerFile), b, 0o600); err != nil {
		t.Fatal(err)
	}
}

func signedMarker(t *testing.T, s signer, namespace string, payload []byte) marker {
	t.Helper()
	return marker{
		Payload:   base64.StdEncoding.EncodeToString(payload),
		Signature: string(s.sign(t, namespace, payload)),
	}
}

func enrolledRoot(t *testing.T, s signer, driveID string) string {
	t.Helper()
	root := t.TempDir()
	p := payloadBytes(t, drive.Identity{Version: 1, DriveID: driveID, EnrolledAt: enrolledAt})
	writeMarkerFile(t, root, signedMarker(t, s, drive.MarkerNamespace, p))
	return root
}

func openValid(t *testing.T) drive.Drive {
	t.Helper()
	s := newSigner(t)
	root := enrolledRoot(t, s, "recovery-test")
	d, err := drive.Open(root, []ssh.PublicKey{s.pub})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	return d
}

func expectRejected(t *testing.T, err error) {
	t.Helper()
	if err == nil {
		t.Fatal("expected Open to fail")
	}
	if errors.Is(err, drive.ErrNoMarker) {
		t.Fatalf("expected a verification error, not ErrNoMarker: %v", err)
	}
}

func TestOpenReturnsIdentityFromSignedMarker(t *testing.T) {
	s := newSigner(t)
	root := enrolledRoot(t, s, "recovery-test")
	d, err := drive.Open(root, []ssh.PublicKey{s.pub})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if d.Root != root {
		t.Errorf("Root = %q, want %q", d.Root, root)
	}
	if d.Identity.Version != 1 {
		t.Errorf("Version = %d, want 1", d.Identity.Version)
	}
	if d.Identity.DriveID != "recovery-test" {
		t.Errorf("DriveID = %q, want recovery-test", d.Identity.DriveID)
	}
	if !d.Identity.EnrolledAt.Equal(enrolledAt) {
		t.Errorf("EnrolledAt = %v, want %v", d.Identity.EnrolledAt, enrolledAt)
	}
}

func TestOpenAcceptsHandWrittenPayload(t *testing.T) {
	s := newSigner(t)
	root := t.TempDir()
	p := []byte(`{"version":1,"driveId":"drive-0001","enrolledAt":"2026-11-30T18:04:05Z"}`)
	writeMarkerFile(t, root, signedMarker(t, s, drive.MarkerNamespace, p))
	d, err := drive.Open(root, []ssh.PublicKey{s.pub})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if d.Identity.DriveID != "drive-0001" || !d.Identity.EnrolledAt.Equal(enrolledAt) {
		t.Fatalf("unexpected identity %+v", d.Identity)
	}
}

func TestOpenWithoutMarkerReturnsErrNoMarker(t *testing.T) {
	s := newSigner(t)
	_, err := drive.Open(t.TempDir(), []ssh.PublicKey{s.pub})
	if !errors.Is(err, drive.ErrNoMarker) {
		t.Fatalf("expected ErrNoMarker, got %v", err)
	}
}

func TestOpenRejectsMarkerThatIsNotJSON(t *testing.T) {
	s := newSigner(t)
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, drive.MarkerFile), []byte("not json {"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := drive.Open(root, []ssh.PublicKey{s.pub})
	expectRejected(t, err)
}

func TestOpenRejectsMarkerSignedByUntrustedKey(t *testing.T) {
	trusted := newSigner(t)
	other := newSigner(t)
	root := enrolledRoot(t, other, "recovery-test")
	_, err := drive.Open(root, []ssh.PublicKey{trusted.pub})
	expectRejected(t, err)
}

func TestOpenRejectsMarkerSignedInWrongNamespace(t *testing.T) {
	s := newSigner(t)
	root := t.TempDir()
	p := payloadBytes(t, drive.Identity{Version: 1, DriveID: "recovery-test", EnrolledAt: enrolledAt})
	writeMarkerFile(t, root, signedMarker(t, s, "deniz-recovery-drive-maintenance", p))
	_, err := drive.Open(root, []ssh.PublicKey{s.pub})
	expectRejected(t, err)
}

func TestOpenRejectsPayloadTamperedAfterSigning(t *testing.T) {
	s := newSigner(t)
	root := t.TempDir()
	signed := payloadBytes(t, drive.Identity{Version: 1, DriveID: "recovery-test", EnrolledAt: enrolledAt})
	m := signedMarker(t, s, drive.MarkerNamespace, signed)
	tampered := payloadBytes(t, drive.Identity{Version: 1, DriveID: "recovery-evil", EnrolledAt: enrolledAt})
	m.Payload = base64.StdEncoding.EncodeToString(tampered)
	writeMarkerFile(t, root, m)
	_, err := drive.Open(root, []ssh.PublicKey{s.pub})
	expectRejected(t, err)
}

func TestOpenRejectsVersionOtherThanOne(t *testing.T) {
	for _, v := range []int{0, 2} {
		s := newSigner(t)
		root := t.TempDir()
		p := payloadBytes(t, drive.Identity{Version: v, DriveID: "recovery-test", EnrolledAt: enrolledAt})
		writeMarkerFile(t, root, signedMarker(t, s, drive.MarkerNamespace, p))
		_, err := drive.Open(root, []ssh.PublicKey{s.pub})
		if err == nil {
			t.Errorf("version %d: expected Open to fail", v)
		} else if errors.Is(err, drive.ErrNoMarker) {
			t.Errorf("version %d: expected verification error, got ErrNoMarker", v)
		}
	}
}

func TestOpenValidatesDriveIDFormat(t *testing.T) {
	cases := []struct {
		id    string
		valid bool
	}{
		{"AB", false},
		{"Upper-case", false},
		{"x", false},
		{"ab", false},
		{"", false},
		{"-abc", false},
		{"ab_c", false},
		{"ab.c", false},
		{"abc", true},
		{"0ab", true},
		{"a--", true},
		{"recovery-test", true},
		{"a" + strings.Repeat("b", 62), true},
		{"a" + strings.Repeat("b", 63), false},
	}
	s := newSigner(t)
	for _, tc := range cases {
		t.Run(tc.id, func(t *testing.T) {
			root := enrolledRoot(t, s, tc.id)
			d, err := drive.Open(root, []ssh.PublicKey{s.pub})
			if tc.valid {
				if err != nil {
					t.Fatalf("driveId %q should be accepted, got %v", tc.id, err)
				}
				if d.Identity.DriveID != tc.id {
					t.Fatalf("DriveID = %q, want %q", d.Identity.DriveID, tc.id)
				}
				return
			}
			expectRejected(t, err)
		})
	}
}

func TestOpenRejectsEmptyTrustedList(t *testing.T) {
	s := newSigner(t)
	root := enrolledRoot(t, s, "recovery-test")
	_, err := drive.Open(root, nil)
	expectRejected(t, err)
	_, err = drive.Open(root, []ssh.PublicKey{})
	expectRejected(t, err)
}

func TestDrivePaths(t *testing.T) {
	d := openValid(t)
	if got, want := d.ResticRoot(), filepath.Join(d.Root, "restic"); got != want {
		t.Errorf("ResticRoot = %q, want %q", got, want)
	}
	if got, want := d.ConfigPath(), filepath.Join(d.Root, ".recovery-drive", "config.json"); got != want {
		t.Errorf("ConfigPath = %q, want %q", got, want)
	}
	if got, want := d.ManifestDir("pi"), filepath.Join(d.Root, "restic", "pi", "ready"); got != want {
		t.Errorf("ManifestDir(pi) = %q, want %q", got, want)
	}
	if got, want := d.ManifestDir("forge"), filepath.Join(d.Root, "restic", "forge", "ready"); got != want {
		t.Errorf("ManifestDir(forge) = %q, want %q", got, want)
	}
}

func writeConfig(t *testing.T, d drive.Drive, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(d.ConfigPath()), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(d.ConfigPath(), []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestLoadConfigReadsAllFields(t *testing.T) {
	d := openValid(t)
	writeConfig(t, d, `{
		"tailnet": {"authKey": "tskey-auth-abc", "hostname": "drive-a", "controlUrl": "https://hs.example"},
		"port": 9123,
		"heartbeat": {"betterStackUrl": "https://bs.example/hb", "controlPlaneUrl": "https://cp.example", "controlPlaneToken": "tok"}
	}`)
	c, err := d.LoadConfig()
	if err != nil {
		t.Fatalf("LoadConfig: %v", err)
	}
	if c.Tailnet.AuthKey != "tskey-auth-abc" || c.Tailnet.Hostname != "drive-a" || c.Tailnet.ControlURL != "https://hs.example" {
		t.Errorf("tailnet = %+v", c.Tailnet)
	}
	if c.Port != 9123 {
		t.Errorf("Port = %d, want 9123", c.Port)
	}
	if c.Heartbeat.BetterStackURL != "https://bs.example/hb" || c.Heartbeat.ControlPlaneURL != "https://cp.example" || c.Heartbeat.ControlPlaneToken != "tok" {
		t.Errorf("heartbeat = %+v", c.Heartbeat)
	}
}

func TestLoadConfigDefaultsHostnameAndPort(t *testing.T) {
	d := openValid(t)
	writeConfig(t, d, `{"tailnet": {"authKey": "tskey-auth-abc"}}`)
	c, err := d.LoadConfig()
	if err != nil {
		t.Fatalf("LoadConfig: %v", err)
	}
	if c.Tailnet.Hostname != "recovery-drive" {
		t.Errorf("Hostname = %q, want recovery-drive", c.Tailnet.Hostname)
	}
	if c.Port != 8000 {
		t.Errorf("Port = %d, want 8000", c.Port)
	}
	if c.Tailnet.AuthKey != "tskey-auth-abc" {
		t.Errorf("AuthKey = %q", c.Tailnet.AuthKey)
	}
}

func TestLoadConfigErrorsWhenMissing(t *testing.T) {
	d := openValid(t)
	if _, err := d.LoadConfig(); err == nil {
		t.Fatal("expected error for missing config")
	}
}

func TestLoadConfigErrorsOnInvalidJSON(t *testing.T) {
	d := openValid(t)
	writeConfig(t, d, `{"tailnet": `)
	if _, err := d.LoadConfig(); err == nil {
		t.Fatal("expected error for invalid JSON config")
	}
}

func TestLoadStateWithoutFileReturnsEmptyNonNilMap(t *testing.T) {
	d := openValid(t)
	st := d.LoadState()
	if st.LastSnapshot == nil {
		t.Fatal("LastSnapshot is nil, want empty map")
	}
	if len(st.LastSnapshot) != 0 {
		t.Fatalf("LastSnapshot has %d entries, want 0", len(st.LastSnapshot))
	}
	st.LastSnapshot["pi"] = time.Now()
}

func TestSaveStateRoundTripsLastSnapshot(t *testing.T) {
	d := openValid(t)
	if err := os.MkdirAll(filepath.Dir(d.ConfigPath()), 0o700); err != nil {
		t.Fatal(err)
	}
	want := map[string]time.Time{
		"pi":         time.Date(2026, 12, 3, 2, 15, 0, 123000000, time.UTC),
		"forge":      time.Date(2026, 12, 2, 23, 59, 59, 0, time.FixedZone("WET", 0)),
		"pi-archive": time.Date(2026, 11, 1, 4, 0, 0, 0, time.FixedZone("CET", 3600)),
	}
	if err := d.SaveState(drive.State{LastSnapshot: want}); err != nil {
		t.Fatalf("SaveState: %v", err)
	}
	got := d.LoadState().LastSnapshot
	if len(got) != len(want) {
		t.Fatalf("got %d entries, want %d: %v", len(got), len(want), got)
	}
	for k, w := range want {
		g, ok := got[k]
		if !ok {
			t.Errorf("missing %q", k)
			continue
		}
		if !g.Equal(w) {
			t.Errorf("%s = %v, want %v", k, g, w)
		}
	}
}

func TestRepositoriesAreExactlyPiForgePiArchive(t *testing.T) {
	want := []string{"pi", "forge", "pi-archive"}
	if !reflect.DeepEqual(drive.Repositories, want) {
		t.Fatalf("Repositories = %v, want %v", drive.Repositories, want)
	}
}
