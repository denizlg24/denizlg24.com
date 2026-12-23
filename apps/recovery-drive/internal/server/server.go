// Package server is the HTTP surface the drive exposes on the tailnet:
// restic's REST protocol for the repositories, the signed completion
// manifests beside them, and a small control API.
package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	restserver "github.com/restic/rest-server"
	"golang.org/x/crypto/ssh"

	"github.com/denizlg24/recovery-drive/internal/drive"
	"github.com/denizlg24/recovery-drive/internal/grant"
	"github.com/denizlg24/recovery-drive/internal/platform"
)

// Signed READY manifests list every repository object; matches the recovery
// catalog's 16 MiB read limit (infra/dr/lib/recovery_catalog.py).
const maxManifestBytes = 16 << 20

var manifestName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)

type Status struct {
	DriveID          string               `json:"driveId"`
	Mode             string               `json:"mode"`
	MaintenanceUntil *time.Time           `json:"maintenanceUntil,omitempty"`
	LastSnapshot     map[string]time.Time `json:"lastSnapshot"`
	LastRequestAt    *time.Time           `json:"lastRequestAt,omitempty"`
	FreeBytes        uint64               `json:"freeBytes"`
	TotalBytes       uint64               `json:"totalBytes"`
}

type Server struct {
	drive      drive.Drive
	owner      []ssh.PublicKey
	appendOnly http.Handler
	full       http.Handler
	onActivity func()
	now        func() time.Time

	mu          sync.Mutex
	grant       *grant.Grant
	spent       map[string]bool
	state       drive.State
	lastRequest time.Time

	manifestMu sync.Mutex
	saveMu     sync.Mutex
}

// New serves d's repositories. onActivity is called on every repository
// request so the caller can keep the computer awake while a push runs.
func New(d drive.Drive, owner []ssh.PublicKey, onActivity func()) (*Server, error) {
	if err := os.MkdirAll(d.ResticRoot(), 0o700); err != nil {
		return nil, err
	}
	build := func(appendOnly bool) (http.Handler, error) {
		return restserver.NewHandler(&restserver.Server{
			Path:       d.ResticRoot(),
			NoAuth:     true,
			AppendOnly: appendOnly,
		})
	}
	ao, err := build(true)
	if err != nil {
		return nil, err
	}
	full, err := build(false)
	if err != nil {
		return nil, err
	}
	if onActivity == nil {
		onActivity = func() {}
	}
	return &Server{
		drive:      d,
		owner:      owner,
		appendOnly: ao,
		full:       full,
		onActivity: onActivity,
		now:        time.Now,
		spent:      d.LoadSpentGrants(),
		state:      d.LoadState(),
	}, nil
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path
	switch {
	case path == "/_drive/status":
		s.serveStatus(w, r)
		return
	case path == "/_drive/maintenance":
		s.serveMaintenance(w, r)
		return
	}
	parts := strings.SplitN(strings.TrimPrefix(path, "/"), "/", 3)
	if len(parts) == 0 || !slices.Contains(drive.Repositories, parts[0]) {
		http.NotFound(w, r)
		return
	}
	repo := parts[0]
	s.touch()
	if len(parts) >= 2 && parts[1] == "ready" {
		name := ""
		if len(parts) == 3 {
			name = parts[2]
		}
		s.serveManifest(w, r, repo, name)
		return
	}
	handler := s.appendOnly
	if s.inMaintenance() {
		handler = s.full
	}
	rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
	handler.ServeHTTP(rec, r)
	if r.Method == http.MethodPost && rec.status == http.StatusOK {
		s.afterWrite(repo, parts[1:])
	}
}

// afterWrite runs once rest-server has stored an object. URL paths map onto
// rest-server's layout: data packs sit under a two-character fan-out.
func (s *Server) afterWrite(repo string, rest []string) {
	base := filepath.Join(s.drive.ResticRoot(), repo)
	switch {
	case len(rest) == 0 || len(rest) == 1 && rest[0] == "":
		platform.SweepAppleDouble(base)
	case len(rest) == 1:
		platform.DropAppleDouble(filepath.Join(base, rest[0]))
	case len(rest) == 2 && rest[0] == "data" && len(rest[1]) >= 2:
		platform.DropAppleDouble(filepath.Join(base, "data", rest[1][:2], rest[1]))
	case len(rest) == 2:
		platform.DropAppleDouble(filepath.Join(base, rest[0], rest[1]))
		if rest[0] == "snapshots" {
			s.recordSnapshot(repo)
		}
	}
}

// SweepAppleDouble clears AppleDouble files left by earlier sessions.
func (s *Server) SweepAppleDouble() int { return platform.SweepAppleDouble(s.drive.ResticRoot()) }

func (s *Server) Status() Status {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := Status{DriveID: s.drive.Identity.DriveID, Mode: "append-only", LastSnapshot: map[string]time.Time{}}
	for k, v := range s.state.LastSnapshot {
		st.LastSnapshot[k] = v
	}
	if s.grant != nil && s.now().Before(s.grant.ExpiresAt) {
		st.Mode = "maintenance"
		until := s.grant.ExpiresAt
		st.MaintenanceUntil = &until
	}
	if !s.lastRequest.IsZero() {
		at := s.lastRequest
		st.LastRequestAt = &at
	}
	st.FreeBytes, st.TotalBytes, _ = platform.FreeBytes(s.drive.Root)
	return st
}

func (s *Server) serveStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	writeJSON(w, http.StatusOK, s.Status())
}

func (s *Server) serveMaintenance(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodPost:
		var env grant.Envelope
		if err := json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&env); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "body is not a grant envelope"})
			return
		}
		g, err := grant.Verify(env, s.owner, s.drive.Identity.DriveID, s.now())
		if err != nil {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error()})
			return
		}
		s.mu.Lock()
		if s.spent[g.Nonce] {
			s.mu.Unlock()
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "grant was already ended"})
			return
		}
		s.grant = &g
		s.mu.Unlock()
		log.Printf("maintenance granted until %s", g.ExpiresAt.Format(time.RFC3339))
		writeJSON(w, http.StatusOK, map[string]any{"mode": "maintenance", "until": g.ExpiresAt})
	case http.MethodDelete:
		s.mu.Lock()
		var err error
		if s.grant != nil {
			s.spent[s.grant.Nonce] = true
			s.grant = nil
			err = s.drive.SaveSpentGrants(s.spent)
		}
		s.mu.Unlock()
		if err != nil {
			log.Printf("persist ended grants: %v", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "cannot record ended grant"})
			return
		}
		log.Print("maintenance ended")
		writeJSON(w, http.StatusOK, map[string]string{"mode": "append-only"})
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

// serveManifest stores the signed completion manifests that make a snapshot
// count as offsite. Like the repositories, they are append-only: rewriting
// one with different bytes, or deleting it, needs a maintenance grant.
func (s *Server) serveManifest(w http.ResponseWriter, r *http.Request, repo, name string) {
	dir := s.drive.ManifestDir(repo)
	if name == "" {
		if r.Method != http.MethodGet {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		entries, err := os.ReadDir(dir)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			http.Error(w, "cannot list manifests", http.StatusInternalServerError)
			return
		}
		names := []string{}
		for _, e := range entries {
			if e.Type().IsRegular() && manifestName.MatchString(e.Name()) {
				names = append(names, e.Name())
			}
		}
		sort.Strings(names)
		writeJSON(w, http.StatusOK, names)
		return
	}
	if !manifestName.MatchString(name) {
		http.NotFound(w, r)
		return
	}
	path := filepath.Join(dir, name)
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		http.ServeFile(w, r, path)
	case http.MethodPut:
		body, err := io.ReadAll(io.LimitReader(r.Body, maxManifestBytes+1))
		if err != nil {
			http.Error(w, "cannot read body", http.StatusBadRequest)
			return
		}
		if len(body) > maxManifestBytes {
			http.Error(w, "manifest too large", http.StatusRequestEntityTooLarge)
			return
		}
		s.manifestMu.Lock()
		defer s.manifestMu.Unlock()
		existing, err := os.ReadFile(path)
		if err == nil {
			if bytes.Equal(existing, body) {
				w.WriteHeader(http.StatusOK)
				return
			}
			if !s.inMaintenance() {
				http.Error(w, "manifest exists; append-only", http.StatusForbidden)
				return
			}
		}
		if err := os.MkdirAll(dir, 0o700); err != nil {
			http.Error(w, "cannot store manifest", http.StatusInternalServerError)
			return
		}
		if err := writeFileSync(path, body); err != nil {
			http.Error(w, "cannot store manifest", http.StatusInternalServerError)
			return
		}
		platform.DropAppleDouble(path)
		w.WriteHeader(http.StatusOK)
	case http.MethodDelete:
		s.manifestMu.Lock()
		defer s.manifestMu.Unlock()
		if !s.inMaintenance() {
			http.Error(w, "append-only", http.StatusForbidden)
			return
		}
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			http.Error(w, "cannot delete manifest", http.StatusInternalServerError)
			return
		}
		w.WriteHeader(http.StatusOK)
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

func (s *Server) inMaintenance() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.grant == nil {
		return false
	}
	if !s.now().Before(s.grant.ExpiresAt) {
		s.spent[s.grant.Nonce] = true
		s.grant = nil
		if err := s.drive.SaveSpentGrants(s.spent); err != nil {
			log.Printf("persist ended grants: %v", err)
		}
		log.Print("maintenance grant expired")
		return false
	}
	return true
}

func (s *Server) touch() {
	s.mu.Lock()
	s.lastRequest = s.now()
	s.mu.Unlock()
	s.onActivity()
}

func (s *Server) recordSnapshot(repo string) {
	s.saveMu.Lock()
	defer s.saveMu.Unlock()
	s.mu.Lock()
	s.state.LastSnapshot[repo] = s.now().UTC()
	st := drive.State{LastSnapshot: map[string]time.Time{}}
	for k, v := range s.state.LastSnapshot {
		st.LastSnapshot[k] = v
	}
	s.mu.Unlock()
	if err := s.drive.SaveState(st); err != nil {
		log.Printf("save state: %v", err)
	}
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(code int) {
	r.status = code
	r.ResponseWriter.WriteHeader(code)
}

func (r *statusRecorder) Unwrap() http.ResponseWriter { return r.ResponseWriter }

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// The temp name starts with a dot, which manifestName rejects, so it can never
// collide with a stored manifest.
func writeFileSync(path string, body []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".put-*.tmp")
	if err != nil {
		return err
	}
	tmp := f.Name()
	if _, err := f.Write(body); err != nil {
		f.Close()
		os.Remove(tmp)
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		os.Remove(tmp)
		return err
	}
	if err := f.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}
