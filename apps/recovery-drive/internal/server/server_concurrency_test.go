package server_test

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"sync"
	"testing"
	"time"

	"github.com/denizlg24/recovery-drive/internal/drive"
	"github.com/denizlg24/recovery-drive/internal/grant"
	"github.com/denizlg24/recovery-drive/internal/server"
	"golang.org/x/crypto/ssh"
)

func rawDo(client *http.Client, method, target string, body []byte) (int, []byte, error) {
	var r io.Reader
	if body != nil {
		r = bytes.NewReader(body)
	}
	req, err := http.NewRequest(method, target, r)
	if err != nil {
		return 0, nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(resp.Body)
	return resp.StatusCode, b, err
}

func (f *fixture) restarted() *fixture {
	f.t.Helper()
	s, err := server.New(f.d, []ssh.PublicKey{f.owner.pub}, func() {})
	if err != nil {
		f.t.Fatalf("server.New on the same drive: %v", err)
	}
	srv := httptest.NewServer(s)
	f.t.Cleanup(srv.Close)
	return &fixture{t: f.t, d: f.d, owner: f.owner, srv: srv, activity: f.activity}
}

func (f *fixture) grantWithNonce(nonce string) []byte {
	f.t.Helper()
	now := time.Now().UTC().Truncate(time.Second)
	payload, err := json.Marshal(grant.Grant{
		Version:   1,
		DriveID:   testDriveID,
		IssuedAt:  now.Add(-time.Minute),
		ExpiresAt: now.Add(time.Hour),
		Nonce:     nonce,
	})
	if err != nil {
		f.t.Fatal(err)
	}
	env, err := json.Marshal(grant.Envelope{
		Payload:   base64.StdEncoding.EncodeToString(payload),
		Signature: f.owner.sign(f.t, grant.Namespace, payload),
	})
	if err != nil {
		f.t.Fatal(err)
	}
	return env
}

func errorMessage(t *testing.T, r response) string {
	t.Helper()
	var body struct {
		Error string `json:"error"`
	}
	if err := json.Unmarshal(r.body, &body); err != nil {
		t.Fatalf("error body is not JSON: %v: %q", err, r.body)
	}
	return body.Error
}

func spentGrantsPath(d drive.Drive) string {
	return filepath.Join(d.Root, ".recovery-drive", "spent-grants.json")
}

var concurrentManifestName = regexp.MustCompile(`^m-[0-9]+$`)

func TestConcurrentFirstWritesToOneManifestLetExactlyOneWin(t *testing.T) {
	f := newFixture(t)
	client := f.srv.Client()
	const rounds = 40

	stopListing := make(chan struct{})
	strayNames := make(chan string, 64)
	var listing sync.WaitGroup
	listing.Add(1)
	go func() {
		defer listing.Done()
		for {
			select {
			case <-stopListing:
				return
			default:
			}
			code, body, err := rawDo(client, http.MethodGet, f.srv.URL+"/pi/ready/", nil)
			if err != nil || code != http.StatusOK {
				continue
			}
			var names []string
			if json.Unmarshal(body, &names) != nil {
				select {
				case strayNames <- "<listing not JSON: " + string(body) + ">":
				default:
				}
				continue
			}
			for _, n := range names {
				if !concurrentManifestName.MatchString(n) {
					select {
					case strayNames <- n:
					default:
					}
				}
			}
		}
	}()

	var wantNames []string
	for i := range rounds {
		name := fmt.Sprintf("m-%02d", i)
		wantNames = append(wantNames, name)
		bodies := [2][]byte{[]byte("A-" + name), []byte("B-" + name)}
		var codes [2]int
		var errs [2]error
		start := make(chan struct{})
		var wg sync.WaitGroup
		for j := range 2 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-start
				codes[j], _, errs[j] = rawDo(client, http.MethodPut, f.srv.URL+"/pi/ready/"+name, bodies[j])
			}()
		}
		close(start)
		wg.Wait()
		for j := range 2 {
			if errs[j] != nil {
				t.Fatalf("%s: PUT %d: %v", name, j, errs[j])
			}
		}

		winner := -1
		switch {
		case codes[0] == http.StatusOK && codes[1] == http.StatusForbidden:
			winner = 0
		case codes[1] == http.StatusOK && codes[0] == http.StatusForbidden:
			winner = 1
		default:
			stored := f.do(http.MethodGet, "/pi/ready/"+name, nil)
			t.Fatalf("%s: concurrent PUT statuses = %v for bodies %q, want exactly one 200 and one 403 (stored now: %d %q)", name, codes, bodies, stored.code, stored.body)
		}
		got := f.expect(http.MethodGet, "/pi/ready/"+name, nil, http.StatusOK)
		if !bytes.Equal(got.body, bodies[winner]) {
			t.Fatalf("%s: stored manifest = %q, want the 200 writer's body %q", name, got.body, bodies[winner])
		}
		f.expect(http.MethodPut, "/pi/ready/"+name, bodies[winner], http.StatusOK)
	}

	close(stopListing)
	listing.Wait()
	close(strayNames)
	for n := range strayNames {
		t.Errorf("listing showed a name that was never PUT: %q", n)
	}
	if got := f.listManifests("pi"); !reflect.DeepEqual(got, wantNames) {
		t.Fatalf("final listing = %v, want %v", got, wantNames)
	}
}

func TestManifestNamedLikeATempFileIsAnOrdinaryManifest(t *testing.T) {
	f := newFixture(t)
	f.expect(http.MethodPut, "/pi/ready/m1.tmp", []byte("body A"), http.StatusOK)
	f.expect(http.MethodPut, "/pi/ready/m1", []byte("body B"), http.StatusOK)

	if got := f.expect(http.MethodGet, "/pi/ready/m1.tmp", nil, http.StatusOK); string(got.body) != "body A" {
		t.Errorf("m1.tmp = %q, want %q", got.body, "body A")
	}
	if got := f.expect(http.MethodGet, "/pi/ready/m1", nil, http.StatusOK); string(got.body) != "body B" {
		t.Errorf("m1 = %q, want %q", got.body, "body B")
	}
	if got := f.listManifests("pi"); !reflect.DeepEqual(got, []string{"m1", "m1.tmp"}) {
		t.Fatalf("listing = %v, want [m1 m1.tmp]", got)
	}
}

func TestEndedGrantStaysEndedAcrossARestart(t *testing.T) {
	f := newFixture(t)
	g := f.freshGrant()
	f.expect(http.MethodPost, "/_drive/maintenance", g, http.StatusOK)
	f.expect(http.MethodDelete, "/_drive/maintenance", nil, http.StatusOK)

	r2 := f.restarted()
	r := r2.do(http.MethodPost, "/_drive/maintenance", g)
	if r.code != http.StatusForbidden {
		t.Fatalf("replayed grant after restart: status %d, want 403 (body %q)", r.code, r.body)
	}
	if msg := errorMessage(t, r); msg != "grant was already ended" {
		t.Fatalf("replay error = %q, want %q", msg, "grant was already ended")
	}
	if st, _ := r2.status(); st.Mode != "append-only" {
		t.Fatalf("mode = %q after refused replay, want append-only", st.Mode)
	}

	r2.expect(http.MethodPost, "/_drive/maintenance", r2.freshGrant(), http.StatusOK)
	if st, _ := r2.status(); st.Mode != "maintenance" {
		t.Fatalf("mode = %q after fresh grant, want maintenance", st.Mode)
	}
}

func TestEndedGrantNonceIsPersistedOnTheDrive(t *testing.T) {
	f := newFixture(t)
	nonce := randomNonce(t)
	f.expect(http.MethodPost, "/_drive/maintenance", f.grantWithNonce(nonce), http.StatusOK)
	f.expect(http.MethodDelete, "/_drive/maintenance", nil, http.StatusOK)

	raw, err := os.ReadFile(spentGrantsPath(f.d))
	if err != nil {
		t.Fatalf("spent-grants file not written: %v", err)
	}
	if !json.Valid(raw) {
		t.Fatalf("spent-grants file is not JSON: %q", raw)
	}
	if !f.d.LoadSpentGrants()[nonce] {
		t.Fatalf("LoadSpentGrants() = %v, want it to contain the ended nonce %q", f.d.LoadSpentGrants(), nonce)
	}
}

func TestMissingSpentGrantsFileMeansNothingIsSpent(t *testing.T) {
	f := newFixture(t)
	nonce := randomNonce(t)
	g := f.grantWithNonce(nonce)
	f.expect(http.MethodPost, "/_drive/maintenance", g, http.StatusOK)
	f.expect(http.MethodDelete, "/_drive/maintenance", nil, http.StatusOK)
	if err := os.Remove(spentGrantsPath(f.d)); err != nil && !os.IsNotExist(err) {
		t.Fatalf("removing spent-grants file: %v", err)
	}

	r2 := f.restarted()
	r2.expect(http.MethodPost, "/_drive/maintenance", g, http.StatusOK)
}

func TestCorruptSpentGrantsFileMeansNothingIsSpent(t *testing.T) {
	f := newFixture(t)
	nonce := randomNonce(t)
	g := f.grantWithNonce(nonce)
	f.expect(http.MethodPost, "/_drive/maintenance", g, http.StatusOK)
	f.expect(http.MethodDelete, "/_drive/maintenance", nil, http.StatusOK)
	if err := os.MkdirAll(filepath.Dir(spentGrantsPath(f.d)), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(spentGrantsPath(f.d), []byte("{\"not\": json"), 0o600); err != nil {
		t.Fatal(err)
	}

	r2 := f.restarted()
	r2.expect(http.MethodPost, "/_drive/maintenance", g, http.StatusOK)
	if st, _ := r2.status(); st.Mode != "maintenance" {
		t.Fatalf("mode = %q, want maintenance", st.Mode)
	}
}

func TestServerStartsOnADriveWithACorruptSpentGrantsFile(t *testing.T) {
	f := newFixture(t)
	if err := os.MkdirAll(filepath.Dir(spentGrantsPath(f.d)), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(spentGrantsPath(f.d), []byte("\x00\x01garbage"), 0o600); err != nil {
		t.Fatal(err)
	}
	r2 := f.restarted()
	r2.expect(http.MethodPost, "/_drive/maintenance", r2.freshGrant(), http.StatusOK)
}

func snapshotID(content []byte) string {
	sum := sha256.Sum256(content)
	return hex.EncodeToString(sum[:])
}

func TestSnapshotUploadRecordsLastSnapshot(t *testing.T) {
	f := newFixture(t)
	f.expect(http.MethodPost, "/forge/?create=true", nil, http.StatusOK)
	before := time.Now().Add(-time.Second)
	content := []byte("snapshot forge single")
	f.expect(http.MethodPost, "/forge/snapshots/"+snapshotID(content), content, http.StatusOK)
	st, _ := f.status()
	ts, ok := st.LastSnapshot["forge"]
	if !ok {
		t.Fatalf("lastSnapshot has no forge entry after a snapshot upload: %v", st.LastSnapshot)
	}
	if ts.Before(before) {
		t.Fatalf("lastSnapshot.forge = %v, want at or after %v", ts, before)
	}
}

func TestConcurrentSnapshotUploadsAllSurviveAReload(t *testing.T) {
	f := newFixture(t)
	client := f.srv.Client()
	for _, repo := range drive.Repositories {
		f.expect(http.MethodPost, "/"+repo+"/?create=true", nil, http.StatusOK)
	}

	const rounds = 25
	var lastRoundStart time.Time
	for i := range rounds {
		lastRoundStart = time.Now().Add(-time.Second)
		start := make(chan struct{})
		var wg sync.WaitGroup
		errs := make([]error, len(drive.Repositories))
		for k, repo := range drive.Repositories {
			wg.Add(1)
			go func() {
				defer wg.Done()
				content := []byte(fmt.Sprintf("snapshot %s round %d", repo, i))
				<-start
				code, body, err := rawDo(client, http.MethodPost, f.srv.URL+"/"+repo+"/snapshots/"+snapshotID(content), content)
				if err != nil {
					errs[k] = err
				} else if code != http.StatusOK {
					errs[k] = fmt.Errorf("status %d: %q", code, body)
				}
			}()
		}
		close(start)
		wg.Wait()
		for k, err := range errs {
			if err != nil {
				t.Fatalf("round %d, %s snapshot upload: %v", i, drive.Repositories[k], err)
			}
		}
	}

	check := func(source string, got map[string]time.Time) []string {
		var problems []string
		for _, repo := range drive.Repositories {
			ts, ok := got[repo]
			if !ok {
				problems = append(problems, fmt.Sprintf("%s: no %s entry (%v)", source, repo, got))
				continue
			}
			if ts.Before(lastRoundStart) {
				problems = append(problems, fmt.Sprintf("%s: %s = %v, older than the last round's start %v", source, repo, ts, lastRoundStart))
			}
		}
		return problems
	}

	deadline := time.Now().Add(3 * time.Second)
	var problems []string
	for {
		problems = nil
		raw, err := os.ReadFile(f.d.StatePath())
		switch {
		case err != nil:
			problems = append(problems, fmt.Sprintf("state file unreadable: %v", err))
		case !json.Valid(raw):
			problems = append(problems, fmt.Sprintf("state file is not valid JSON: %q", raw))
		}
		problems = append(problems, check("drive.LoadState", f.d.LoadState().LastSnapshot)...)
		if len(problems) == 0 || time.Now().After(deadline) {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	for _, p := range problems {
		t.Error(p)
	}

	st, _ := f.restarted().status()
	for _, p := range check("status after restart", st.LastSnapshot) {
		t.Error(p)
	}
}
