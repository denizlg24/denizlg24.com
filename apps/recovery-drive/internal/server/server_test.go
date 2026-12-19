package server_test

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/denizlg24/recovery-drive/internal/drive"
	"github.com/denizlg24/recovery-drive/internal/grant"
	"github.com/denizlg24/recovery-drive/internal/server"
	"golang.org/x/crypto/ssh"
)

const testDriveID = "recovery-test"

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

func (s signer) sign(t *testing.T, namespace string, message []byte) string {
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
	return string(sig)
}

type fixture struct {
	t        *testing.T
	d        drive.Drive
	owner    signer
	srv      *httptest.Server
	activity *atomic.Int64
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	enroller := newSigner(t)
	root := t.TempDir()
	payload, err := json.Marshal(drive.Identity{Version: 1, DriveID: testDriveID, EnrolledAt: time.Now().UTC().Add(-24 * time.Hour).Truncate(time.Second)})
	if err != nil {
		t.Fatal(err)
	}
	marker, err := json.Marshal(map[string]string{
		"payload":   base64.StdEncoding.EncodeToString(payload),
		"signature": enroller.sign(t, drive.MarkerNamespace, payload),
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, drive.MarkerFile), marker, 0o600); err != nil {
		t.Fatal(err)
	}
	d, err := drive.Open(root, []ssh.PublicKey{enroller.pub})
	if err != nil {
		t.Fatalf("drive.Open: %v", err)
	}
	owner := newSigner(t)
	var activity atomic.Int64
	s, err := server.New(d, []ssh.PublicKey{owner.pub}, func() { activity.Add(1) })
	if err != nil {
		t.Fatalf("server.New: %v", err)
	}
	srv := httptest.NewServer(s)
	t.Cleanup(srv.Close)
	return &fixture{t: t, d: d, owner: owner, srv: srv, activity: &activity}
}

type response struct {
	code int
	body []byte
}

func (f *fixture) do(method, path string, body []byte) response {
	f.t.Helper()
	u, err := url.Parse(f.srv.URL + path)
	if err != nil {
		f.t.Fatal(err)
	}
	var r io.Reader
	if body != nil {
		r = bytes.NewReader(body)
	}
	req, err := http.NewRequest(method, u.String(), r)
	if err != nil {
		f.t.Fatal(err)
	}
	req.URL = u
	resp, err := f.srv.Client().Do(req)
	if err != nil {
		f.t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(resp.Body)
	if err != nil {
		f.t.Fatal(err)
	}
	return response{code: resp.StatusCode, body: b}
}

func (f *fixture) expect(method, path string, body []byte, code int) response {
	f.t.Helper()
	r := f.do(method, path, body)
	if r.code != code {
		f.t.Fatalf("%s %s: status %d, want %d (body %q)", method, path, r.code, code, truncate(r.body))
	}
	return r
}

func truncate(b []byte) string {
	if len(b) > 300 {
		return string(b[:300]) + "..."
	}
	return string(b)
}

func (f *fixture) status() (server.Status, map[string]json.RawMessage) {
	f.t.Helper()
	r := f.expect(http.MethodGet, "/_drive/status", nil, http.StatusOK)
	var st server.Status
	if err := json.Unmarshal(r.body, &st); err != nil {
		f.t.Fatalf("status body is not JSON: %v: %q", err, r.body)
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(r.body, &raw); err != nil {
		f.t.Fatal(err)
	}
	return st, raw
}

func randomNonce(t *testing.T) string {
	t.Helper()
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(b)
}

func makeGrant(t *testing.T, s signer, driveID string, issued, expires time.Time) []byte {
	t.Helper()
	payload, err := json.Marshal(grant.Grant{
		Version:   1,
		DriveID:   driveID,
		IssuedAt:  issued,
		ExpiresAt: expires,
		Nonce:     randomNonce(t),
	})
	if err != nil {
		t.Fatal(err)
	}
	env, err := json.Marshal(grant.Envelope{
		Payload:   base64.StdEncoding.EncodeToString(payload),
		Signature: s.sign(t, grant.Namespace, payload),
	})
	if err != nil {
		t.Fatal(err)
	}
	return env
}

func (f *fixture) freshGrant() []byte {
	f.t.Helper()
	now := time.Now().UTC().Truncate(time.Second)
	return makeGrant(f.t, f.owner, testDriveID, now.Add(-time.Minute), now.Add(time.Hour))
}

func (f *fixture) enterMaintenance() {
	f.t.Helper()
	f.expect(http.MethodPost, "/_drive/maintenance", f.freshGrant(), http.StatusOK)
}

func expectJSONError(t *testing.T, r response) {
	t.Helper()
	var body struct {
		Error string `json:"error"`
	}
	if err := json.Unmarshal(r.body, &body); err != nil {
		t.Fatalf("error body is not JSON: %v: %q", err, r.body)
	}
	if body.Error == "" {
		t.Fatalf("error body has no \"error\" message: %q", r.body)
	}
}

func TestStatusReportsDriveIdentityAndAppendOnlyMode(t *testing.T) {
	f := newFixture(t)
	st, raw := f.status()
	if st.DriveID != testDriveID {
		t.Errorf("driveId = %q, want %q", st.DriveID, testDriveID)
	}
	if st.Mode != "append-only" {
		t.Errorf("mode = %q, want append-only", st.Mode)
	}
	if st.TotalBytes == 0 {
		t.Error("totalBytes = 0, want > 0")
	}
	if _, ok := raw["freeBytes"]; !ok {
		t.Error("freeBytes missing from status")
	}
	ls, ok := raw["lastSnapshot"]
	if !ok {
		t.Fatal("lastSnapshot missing from status")
	}
	if !strings.HasPrefix(strings.TrimSpace(string(ls)), "{") {
		t.Errorf("lastSnapshot = %s, want a JSON object", ls)
	}
}

func TestUnknownRepositoriesAre404(t *testing.T) {
	f := newFixture(t)
	cases := []struct{ method, path string }{
		{http.MethodPost, "/evil/?create=true"},
		{http.MethodGet, "/evil/config"},
		{http.MethodHead, "/evil/config"},
		{http.MethodGet, "/evil/snapshots/"},
		{http.MethodGet, "/evil/ready/"},
		{http.MethodPut, "/evil/ready/manifest"},
		{http.MethodPost, "/pi-archive2/?create=true"},
		{http.MethodPost, "/PI/?create=true"},
	}
	for _, c := range cases {
		t.Run(c.method+" "+c.path, func(t *testing.T) {
			var body []byte
			if c.method == http.MethodPut {
				body = []byte("x")
			}
			r := f.do(c.method, c.path, body)
			if r.code != http.StatusNotFound {
				t.Fatalf("status %d, want 404", r.code)
			}
		})
	}
	for _, name := range []string{"evil", "pi-archive2", "PI"} {
		if _, err := os.Stat(filepath.Join(f.d.ResticRoot(), name)); err == nil {
			t.Errorf("a directory for unknown repository %q was created", name)
		}
	}
}

func TestKnownRepositoriesCanBeCreated(t *testing.T) {
	f := newFixture(t)
	for _, repo := range drive.Repositories {
		f.expect(http.MethodPost, "/"+repo+"/?create=true", nil, http.StatusOK)
	}
}

func uploadBlob(f *fixture, repo string, content []byte) string {
	f.t.Helper()
	sum := sha256.Sum256(content)
	id := hex.EncodeToString(sum[:])
	f.expect(http.MethodPost, "/"+repo+"/data/"+id, content, http.StatusOK)
	return id
}

func TestAppendOnlyRefusesRepositoryDeletes(t *testing.T) {
	f := newFixture(t)
	f.expect(http.MethodPost, "/pi/?create=true", nil, http.StatusOK)
	id := uploadBlob(f, "pi", []byte("pack file contents"))
	r := f.do(http.MethodDelete, "/pi/data/"+id, nil)
	if r.code >= 200 && r.code < 300 {
		t.Fatalf("DELETE of a data file succeeded in append-only mode (status %d)", r.code)
	}
	got := f.expect(http.MethodGet, "/pi/data/"+id, nil, http.StatusOK)
	if !bytes.Equal(got.body, []byte("pack file contents")) {
		t.Fatal("data file changed after refused delete")
	}
}

func TestMaintenanceAllowsRepositoryDeletes(t *testing.T) {
	f := newFixture(t)
	f.expect(http.MethodPost, "/pi/?create=true", nil, http.StatusOK)
	id := uploadBlob(f, "pi", []byte("pack file contents"))
	f.enterMaintenance()
	f.expect(http.MethodDelete, "/pi/data/"+id, nil, http.StatusOK)
}

func TestValidGrantEntersMaintenance(t *testing.T) {
	f := newFixture(t)
	f.enterMaintenance()
	st, _ := f.status()
	if st.Mode != "maintenance" {
		t.Errorf("mode = %q, want maintenance", st.Mode)
	}
	if st.MaintenanceUntil == nil {
		t.Fatal("maintenanceUntil not set")
	}
	if !st.MaintenanceUntil.After(time.Now()) {
		t.Errorf("maintenanceUntil = %v, want a time in the future", st.MaintenanceUntil)
	}
}

func TestInvalidGrantsAreForbidden(t *testing.T) {
	f := newFixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	stranger := newSigner(t)
	cases := map[string][]byte{
		"wrong key":   makeGrant(t, stranger, testDriveID, now.Add(-time.Minute), now.Add(time.Hour)),
		"wrong drive": makeGrant(t, f.owner, "recovery-other", now.Add(-time.Minute), now.Add(time.Hour)),
		"expired":     makeGrant(t, f.owner, testDriveID, now.Add(-2*time.Hour), now.Add(-time.Hour)),
		"too long":    makeGrant(t, f.owner, testDriveID, now.Add(-time.Minute), now.Add(13*time.Hour)),
	}
	for name, body := range cases {
		t.Run(name, func(t *testing.T) {
			r := f.do(http.MethodPost, "/_drive/maintenance", body)
			if r.code != http.StatusForbidden {
				t.Fatalf("status %d, want 403 (body %q)", r.code, r.body)
			}
			expectJSONError(t, r)
			st, _ := f.status()
			if st.Mode != "append-only" {
				t.Fatalf("mode = %q after refused grant, want append-only", st.Mode)
			}
		})
	}
}

func TestNonJSONGrantBodyIsBadRequest(t *testing.T) {
	f := newFixture(t)
	r := f.do(http.MethodPost, "/_drive/maintenance", []byte("let me in"))
	if r.code != http.StatusBadRequest {
		t.Fatalf("status %d, want 400", r.code)
	}
	st, _ := f.status()
	if st.Mode != "append-only" {
		t.Fatalf("mode = %q, want append-only", st.Mode)
	}
}

func TestEndingMaintenanceRestoresAppendOnly(t *testing.T) {
	f := newFixture(t)
	f.enterMaintenance()
	f.expect(http.MethodDelete, "/_drive/maintenance", nil, http.StatusOK)
	st, _ := f.status()
	if st.Mode != "append-only" {
		t.Fatalf("mode = %q, want append-only", st.Mode)
	}
}

func TestEndedGrantCannotBeReplayedButAFreshOneWorks(t *testing.T) {
	f := newFixture(t)
	g := f.freshGrant()
	f.expect(http.MethodPost, "/_drive/maintenance", g, http.StatusOK)
	f.expect(http.MethodDelete, "/_drive/maintenance", nil, http.StatusOK)

	r := f.do(http.MethodPost, "/_drive/maintenance", g)
	if r.code != http.StatusForbidden {
		t.Fatalf("replayed grant: status %d, want 403", r.code)
	}
	expectJSONError(t, r)
	if st, _ := f.status(); st.Mode != "append-only" {
		t.Fatalf("mode = %q after replay, want append-only", st.Mode)
	}

	f.expect(http.MethodPost, "/_drive/maintenance", f.freshGrant(), http.StatusOK)
	if st, _ := f.status(); st.Mode != "maintenance" {
		t.Fatalf("mode = %q after fresh grant, want maintenance", st.Mode)
	}
}

func TestManifestPutThenGetReturnsSameBytes(t *testing.T) {
	f := newFixture(t)
	content := []byte("{\"repo\":\"pi\",\"snapshot\":\"abc\"}\n-----BEGIN SSH SIGNATURE-----\n")
	f.expect(http.MethodPut, "/pi/ready/2026-12-03T02.15.00Z.json", content, http.StatusOK)
	got := f.expect(http.MethodGet, "/pi/ready/2026-12-03T02.15.00Z.json", nil, http.StatusOK)
	if !bytes.Equal(got.body, content) {
		t.Fatalf("GET returned %q, want %q", got.body, content)
	}
}

func TestManifestIdenticalRePutIsAccepted(t *testing.T) {
	f := newFixture(t)
	f.expect(http.MethodPut, "/forge/ready/m1", []byte("same"), http.StatusOK)
	f.expect(http.MethodPut, "/forge/ready/m1", []byte("same"), http.StatusOK)
}

func TestManifestOverwriteForbiddenInAppendOnly(t *testing.T) {
	f := newFixture(t)
	f.expect(http.MethodPut, "/pi/ready/m1", []byte("original"), http.StatusOK)
	f.expect(http.MethodPut, "/pi/ready/m1", []byte("replacement"), http.StatusForbidden)
	got := f.expect(http.MethodGet, "/pi/ready/m1", nil, http.StatusOK)
	if string(got.body) != "original" {
		t.Fatalf("manifest = %q after refused overwrite, want original", got.body)
	}
}

func TestManifestDeleteForbiddenInAppendOnly(t *testing.T) {
	f := newFixture(t)
	f.expect(http.MethodPut, "/pi/ready/m1", []byte("original"), http.StatusOK)
	f.expect(http.MethodDelete, "/pi/ready/m1", nil, http.StatusForbidden)
	got := f.expect(http.MethodGet, "/pi/ready/m1", nil, http.StatusOK)
	if string(got.body) != "original" {
		t.Fatalf("manifest = %q after refused delete, want original", got.body)
	}
}

func TestManifestOverwriteAndDeleteAllowedInMaintenance(t *testing.T) {
	f := newFixture(t)
	f.expect(http.MethodPut, "/pi/ready/m1", []byte("original"), http.StatusOK)
	f.expect(http.MethodPut, "/pi/ready/m2", []byte("keep"), http.StatusOK)
	f.enterMaintenance()
	f.expect(http.MethodPut, "/pi/ready/m1", []byte("replacement"), http.StatusOK)
	got := f.expect(http.MethodGet, "/pi/ready/m1", nil, http.StatusOK)
	if string(got.body) != "replacement" {
		t.Fatalf("manifest = %q, want replacement", got.body)
	}
	f.expect(http.MethodDelete, "/pi/ready/m1", nil, http.StatusOK)
	if names := f.listManifests("pi"); !reflect.DeepEqual(names, []string{"m2"}) {
		t.Fatalf("listing after delete = %v, want [m2]", names)
	}
}

func TestManifestRulesReturnAfterMaintenanceEnds(t *testing.T) {
	f := newFixture(t)
	f.expect(http.MethodPut, "/pi/ready/m1", []byte("original"), http.StatusOK)
	f.enterMaintenance()
	f.expect(http.MethodDelete, "/_drive/maintenance", nil, http.StatusOK)
	f.expect(http.MethodPut, "/pi/ready/m1", []byte("replacement"), http.StatusForbidden)
	f.expect(http.MethodDelete, "/pi/ready/m1", nil, http.StatusForbidden)
}

func TestManifestSizeLimit(t *testing.T) {
	f := newFixture(t)
	twoMiB := bytes.Repeat([]byte("b"), 2<<20)
	f.expect(http.MethodPut, "/pi/ready/two-mib", twoMiB, http.StatusOK)
	got := f.expect(http.MethodGet, "/pi/ready/two-mib", nil, http.StatusOK)
	if !bytes.Equal(got.body, twoMiB) {
		t.Fatalf("2 MiB manifest read back as %d bytes, want %d identical bytes", len(got.body), len(twoMiB))
	}
	f.expect(http.MethodPut, "/pi/ready/exactly-16mib", bytes.Repeat([]byte("a"), 16<<20), http.StatusOK)
	f.expect(http.MethodPut, "/pi/ready/over-16mib", bytes.Repeat([]byte("a"), 16<<20+1), http.StatusRequestEntityTooLarge)
	f.expect(http.MethodPut, "/pi/ready/way-over", bytes.Repeat([]byte("a"), 40<<20), http.StatusRequestEntityTooLarge)
	if names := f.listManifests("pi"); !reflect.DeepEqual(names, []string{"exactly-16mib", "two-mib"}) {
		t.Fatalf("listing = %v, want only the manifests within 16 MiB", names)
	}
}

func TestManifestNameValidation(t *testing.T) {
	f := newFixture(t)
	invalid := []string{
		".hidden",
		"a%2Fb",
		"-dash-first",
		"_underscore-first",
		"has%20space",
		"semi%3Bcolon",
		"a" + strings.Repeat("b", 128),
	}
	for _, name := range invalid {
		t.Run("PUT "+name, func(t *testing.T) {
			f.expect(http.MethodPut, "/pi/ready/"+name, []byte("x"), http.StatusNotFound)
		})
	}
	valid := []string{
		"a",
		"Z9",
		"snap_2026-12-03.json",
		"a" + strings.Repeat("b", 127),
	}
	for _, name := range valid {
		t.Run("PUT "+name, func(t *testing.T) {
			f.expect(http.MethodPut, "/pi/ready/"+name, []byte("x"), http.StatusOK)
		})
	}
}

func (f *fixture) listManifests(repo string) []string {
	f.t.Helper()
	r := f.expect(http.MethodGet, "/"+repo+"/ready/", nil, http.StatusOK)
	var names []string
	if err := json.Unmarshal(r.body, &names); err != nil {
		f.t.Fatalf("listing is not a JSON array of strings: %v: %q", err, r.body)
	}
	return names
}

func TestManifestListingIsEmptyArrayWhenNone(t *testing.T) {
	f := newFixture(t)
	r := f.expect(http.MethodGet, "/pi/ready/", nil, http.StatusOK)
	if strings.TrimSpace(string(r.body)) != "[]" {
		t.Fatalf("listing body = %q, want []", r.body)
	}
}

func TestManifestListingIsSortedAndPerRepository(t *testing.T) {
	f := newFixture(t)
	for _, n := range []string{"gamma-2", "beta", "alpha.1", "alpha"} {
		f.expect(http.MethodPut, "/pi/ready/"+n, []byte(n), http.StatusOK)
	}
	f.expect(http.MethodPut, "/pi-archive/ready/archive-1", []byte("a"), http.StatusOK)

	want := []string{"alpha", "alpha.1", "beta", "gamma-2"}
	if got := f.listManifests("pi"); !reflect.DeepEqual(got, want) {
		t.Fatalf("pi listing = %v, want %v", got, want)
	}
	if got := f.listManifests("pi-archive"); !reflect.DeepEqual(got, []string{"archive-1"}) {
		t.Fatalf("pi-archive listing = %v, want [archive-1]", got)
	}
	r := f.expect(http.MethodGet, "/forge/ready/", nil, http.StatusOK)
	if strings.TrimSpace(string(r.body)) != "[]" {
		t.Fatalf("forge listing = %q, want []", r.body)
	}
}

func TestOnActivityFiresForManifestRequests(t *testing.T) {
	f := newFixture(t)
	before := f.activity.Load()
	f.expect(http.MethodPut, "/pi/ready/m1", []byte("x"), http.StatusOK)
	if f.activity.Load() <= before {
		t.Fatal("onActivity not called for manifest PUT")
	}
	before = f.activity.Load()
	f.expect(http.MethodGet, "/pi/ready/", nil, http.StatusOK)
	if f.activity.Load() <= before {
		t.Fatal("onActivity not called for manifest listing")
	}
}

func TestOnActivityFiresForRepositoryRequests(t *testing.T) {
	f := newFixture(t)
	before := f.activity.Load()
	f.expect(http.MethodPost, "/forge/?create=true", nil, http.StatusOK)
	if f.activity.Load() <= before {
		t.Fatal("onActivity not called for repository create")
	}
	before = f.activity.Load()
	f.do(http.MethodGet, "/forge/config", nil)
	if f.activity.Load() <= before {
		t.Fatal("onActivity not called for repository GET")
	}
}

type restic struct {
	t    *testing.T
	repo string
	env  []string
}

func newRestic(t *testing.T, f *fixture, repo string) restic {
	t.Helper()
	if _, err := exec.LookPath("restic"); err != nil {
		t.Skip("restic not on PATH")
	}
	env := []string{
		"RESTIC_PASSWORD=correct horse battery staple",
		"RESTIC_CACHE_DIR=" + t.TempDir(),
		"HOME=" + t.TempDir(),
		"PATH=" + os.Getenv("PATH"),
		"TMPDIR=" + t.TempDir(),
	}
	return restic{t: t, repo: "rest:" + f.srv.URL + "/" + repo + "/", env: env}
}

func (r restic) run(args ...string) ([]byte, error) {
	r.t.Helper()
	cmd := exec.Command("restic", append([]string{"-r", r.repo}, args...)...)
	cmd.Env = r.env
	return cmd.CombinedOutput()
}

func (r restic) mustRun(args ...string) []byte {
	r.t.Helper()
	out, err := r.run(args...)
	if err != nil {
		r.t.Fatalf("restic %v: %v\n%s", args, err, out)
	}
	return out
}

func (r restic) snapshotCount() int {
	r.t.Helper()
	cmd := exec.Command("restic", "-r", r.repo, "snapshots", "--json")
	cmd.Env = r.env
	out, err := cmd.Output()
	if err != nil {
		r.t.Fatalf("restic snapshots: %v", err)
	}
	var snaps []json.RawMessage
	if err := json.Unmarshal(out, &snaps); err != nil {
		r.t.Fatalf("restic snapshots output not JSON: %v: %q", err, out)
	}
	return len(snaps)
}

func backupTwice(t *testing.T, r restic) {
	t.Helper()
	src := t.TempDir()
	if err := os.WriteFile(filepath.Join(src, "a.txt"), []byte("first version\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	r.mustRun("backup", src)
	if err := os.WriteFile(filepath.Join(src, "a.txt"), []byte("second version, different content\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src, "b.txt"), []byte("another file\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	r.mustRun("backup", src)
	if n := r.snapshotCount(); n != 2 {
		t.Fatalf("snapshot count after two backups = %d, want 2", n)
	}
}

func TestResticForgetFailsInAppendOnly(t *testing.T) {
	f := newFixture(t)
	r := newRestic(t, f, "pi")
	r.mustRun("init")
	backupTwice(t, r)

	out, err := r.run("forget", "--keep-last", "1")
	if err == nil {
		t.Fatalf("restic forget succeeded in append-only mode:\n%s", out)
	}
	t.Logf("restic forget refused as expected:\n%s", out)
	if n := r.snapshotCount(); n != 2 {
		t.Fatalf("snapshot count after refused forget = %d, want 2", n)
	}
}

func TestResticBackupRecordsLastSnapshot(t *testing.T) {
	f := newFixture(t)
	start := time.Now().Add(-time.Minute)
	r := newRestic(t, f, "pi")
	r.mustRun("init")
	src := t.TempDir()
	if err := os.WriteFile(filepath.Join(src, "a.txt"), []byte("hello\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	r.mustRun("backup", src)

	st, _ := f.status()
	ts, ok := st.LastSnapshot["pi"]
	if !ok {
		t.Fatalf("lastSnapshot has no pi entry: %v", st.LastSnapshot)
	}
	if ts.Before(start) || ts.After(time.Now().Add(time.Minute)) {
		t.Fatalf("lastSnapshot.pi = %v, want a time during this test", ts)
	}
	if _, ok := st.LastSnapshot["forge"]; ok {
		t.Errorf("lastSnapshot has a forge entry though only pi was backed up")
	}
}

func TestResticPruneSucceedsUnderMaintenanceGrant(t *testing.T) {
	f := newFixture(t)
	r := newRestic(t, f, "pi")
	r.mustRun("init")
	backupTwice(t, r)

	f.enterMaintenance()
	r.mustRun("forget", "--keep-last", "1", "--prune")
	if n := r.snapshotCount(); n != 1 {
		t.Fatalf("snapshot count after forget --prune = %d, want 1", n)
	}
	r.mustRun("check")

	f.expect(http.MethodDelete, "/_drive/maintenance", nil, http.StatusOK)
	st, _ := f.status()
	if st.Mode != "append-only" {
		t.Fatalf("mode = %q after ending maintenance, want append-only", st.Mode)
	}
}
