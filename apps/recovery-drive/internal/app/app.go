// Package app watches for the recovery drive and serves it on the tailnet
// while it is plugged in.
package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
	"tailscale.com/tsnet"

	"github.com/denizlg24/recovery-drive/internal/drive"
	"github.com/denizlg24/recovery-drive/internal/platform"
	"github.com/denizlg24/recovery-drive/internal/server"
)

type Phase string

const (
	PhaseNoDrive    Phase = "no-drive"
	PhaseNotOurs    Phase = "not-a-recovery-drive"
	PhaseConnecting Phase = "connecting"
	PhaseConnected  Phase = "connected"
	PhaseProblem    Phase = "problem"
)

const (
	scanInterval      = 3 * time.Second
	heartbeatInterval = 5 * time.Minute
	heartbeatCheck    = 15 * time.Second
	awakeAfterRequest = 2 * time.Minute
	lowSpaceFraction  = 0.05
	startRetryDelay   = 30 * time.Second
)

type Options struct {
	Version      string
	TrustedForge []ssh.PublicKey
	Owner        []ssh.PublicKey
	// DevListen serves on a plain local address instead of the tailnet. It
	// exists for testing on the owner's Mac; the installed app never sets it.
	DevListen      string
	VerboseTailnet bool
}

type Snapshot struct {
	Phase     Phase          `json:"phase"`
	Session   bool           `json:"session"`
	Problem   string         `json:"problem,omitempty"`
	Root      string         `json:"root,omitempty"`
	DriveID   string         `json:"driveId,omitempty"`
	Address   string         `json:"address,omitempty"`
	Health    string         `json:"health,omitempty"`
	Server    *server.Status `json:"server,omitempty"`
	CheckedAt time.Time      `json:"checkedAt"`
}

type session struct {
	drive  drive.Drive
	config drive.Config
	server *server.Server
	http   *http.Server
	ts     *tsnet.Server
	cancel context.CancelFunc
	// started closes once the startup path has finished touching ts, so
	// teardown never closes a tsnet server that is still being brought up.
	started chan struct{}
}

type App struct {
	opts      Options
	inhibitor platform.SleepInhibitor

	mu        sync.Mutex
	snap      Snapshot
	current   *session
	ejected   map[string]bool
	lastBusy  time.Time
	inflight  int
	retryAt   time.Time
	listeners []func(Snapshot)
}

func New(opts Options) *App {
	return &App{opts: opts, ejected: map[string]bool{}, snap: Snapshot{Phase: PhaseNoDrive}}
}

// OnChange registers a callback run after every scan with the new state.
func (a *App) OnChange(fn func(Snapshot)) {
	a.mu.Lock()
	a.listeners = append(a.listeners, fn)
	a.mu.Unlock()
}

func (a *App) Snapshot() Snapshot {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.snap
}

func (a *App) Run(ctx context.Context) {
	go a.heartbeatLoop(ctx)
	go a.awakeLoop(ctx)
	ticker := time.NewTicker(scanInterval)
	defer ticker.Stop()
	for {
		a.scan(ctx)
		select {
		case <-ctx.Done():
			if err := a.stop(); err != nil {
				log.Printf("stop: %v", err)
			}
			return
		case <-ticker.C:
		}
	}
}

func (a *App) scan(ctx context.Context) {
	a.mu.Lock()
	cur := a.current
	a.mu.Unlock()

	if cur != nil {
		if _, err := os.Stat(filepath.Join(cur.drive.Root, drive.MarkerFile)); err != nil {
			log.Printf("drive %s went away", cur.drive.Identity.DriveID)
			if err := a.stop(); err != nil {
				log.Printf("stop: %v", err)
			}
			a.publish(Snapshot{Phase: PhaseNoDrive})
			return
		}
		a.refresh(cur)
		return
	}

	roots := platform.CandidateRoots()
	a.forgetEjected(roots)
	var rejected error
	for _, root := range roots {
		if a.isEjected(root) {
			continue
		}
		d, err := drive.Open(root, a.opts.TrustedForge)
		if errors.Is(err, drive.ErrNoMarker) {
			continue
		}
		if err != nil {
			rejected = fmt.Errorf("%s: %w", root, err)
			continue
		}
		a.mu.Lock()
		waiting := time.Now().Before(a.retryAt)
		a.mu.Unlock()
		if waiting {
			return
		}
		a.start(ctx, d)
		return
	}
	if rejected != nil {
		a.publish(Snapshot{Phase: PhaseNotOurs, Problem: rejected.Error()})
		return
	}
	a.publish(Snapshot{Phase: PhaseNoDrive})
}

func (a *App) start(ctx context.Context, d drive.Drive) {
	log.Printf("recovery drive %s found at %s", d.Identity.DriveID, d.Root)
	cfg, err := d.LoadConfig()
	if err != nil {
		a.publish(Snapshot{Phase: PhaseProblem, Root: d.Root, DriveID: d.Identity.DriveID, Problem: err.Error()})
		return
	}
	srv, err := server.New(d, a.opts.Owner, a.markBusy)
	if err != nil {
		a.publish(Snapshot{Phase: PhaseProblem, Root: d.Root, DriveID: d.Identity.DriveID, Problem: err.Error()})
		return
	}
	sctx, cancel := context.WithCancel(ctx)
	s := &session{drive: d, config: cfg, server: srv, cancel: cancel, started: make(chan struct{}),
		http: &http.Server{Handler: a.track(srv), ReadHeaderTimeout: 30 * time.Second}}
	a.mu.Lock()
	a.current = s
	a.mu.Unlock()
	a.publish(Snapshot{Phase: PhaseConnecting, Root: d.Root, DriveID: d.Identity.DriveID})
	go func() {
		if n := srv.SweepAppleDouble(); n > 0 {
			log.Printf("removed %d AppleDouble files", n)
		}
	}()
	go a.serve(sctx, s)
}

func (a *App) serve(ctx context.Context, s *session) {
	var (
		ln      net.Listener
		address string
		err     error
	)
	if a.opts.DevListen != "" {
		ln, err = net.Listen("tcp", a.opts.DevListen)
		address = "http://" + a.opts.DevListen
	} else {
		ln, address, err = a.listenTailnet(ctx, s)
	}
	close(s.started)
	if err != nil {
		a.mu.Lock()
		owned := a.current == s
		if owned {
			a.current = nil
			a.retryAt = time.Now().Add(startRetryDelay)
		}
		a.mu.Unlock()
		if owned && ctx.Err() == nil {
			log.Printf("listen: %v", err)
			a.publish(Snapshot{Phase: PhaseProblem, Root: s.drive.Root, DriveID: s.drive.Identity.DriveID, Problem: err.Error()})
		}
		if owned {
			if err := a.teardown(s); err != nil {
				log.Printf("stop: %v", err)
			}
		}
		return
	}
	log.Printf("serving %s on %s", s.drive.Identity.DriveID, address)
	a.mu.Lock()
	if a.current == s {
		a.snap.Address = address
	}
	a.mu.Unlock()
	a.refresh(s)
	if err := s.http.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Printf("serve: %v", err)
	}
}

func (a *App) listenTailnet(ctx context.Context, s *session) (net.Listener, string, error) {
	if s.config.Tailnet.AuthKey == "" {
		if _, err := os.Stat(filepath.Join(s.drive.TailscaleDir(), "tailscaled.state")); err != nil {
			return nil, "", errors.New("drive config has no tailnet auth key")
		}
	}
	ts := &tsnet.Server{
		Dir:        s.drive.TailscaleDir(),
		Hostname:   s.config.Tailnet.Hostname,
		AuthKey:    s.config.Tailnet.AuthKey,
		ControlURL: s.config.Tailnet.ControlURL,
		Ephemeral:  false,
		Logf:       func(string, ...any) {},
	}
	if a.opts.VerboseTailnet {
		ts.Logf = log.Printf
	}
	a.mu.Lock()
	s.ts = ts
	a.mu.Unlock()
	upCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	status, err := ts.Up(upCtx)
	if err != nil {
		return nil, "", fmt.Errorf("join tailnet: %w", err)
	}
	ln, err := ts.Listen("tcp", fmt.Sprintf(":%d", s.config.Port))
	if err != nil {
		return nil, "", err
	}
	host := s.config.Tailnet.Hostname
	if status.Self != nil && status.Self.DNSName != "" {
		host = strings.TrimSuffix(status.Self.DNSName, ".")
	}
	return ln, fmt.Sprintf("http://%s:%d", host, s.config.Port), nil
}

func (a *App) refresh(s *session) {
	a.mu.Lock()
	if a.current != s {
		a.mu.Unlock()
		return
	}
	prev := a.snap
	a.mu.Unlock()
	if prev.Address == "" {
		if prev.Phase == PhaseProblem {
			return
		}
		a.publishIf(s, Snapshot{Phase: PhaseConnecting, Root: s.drive.Root, DriveID: s.drive.Identity.DriveID})
		return
	}
	status := s.server.Status()
	health := platform.DiskHealth(s.drive.Root)
	snap := Snapshot{Phase: PhaseConnected, Root: s.drive.Root, DriveID: s.drive.Identity.DriveID,
		Address: prev.Address, Health: health, Server: &status}
	switch {
	case health == "Failing" || health == "Unhealthy" || health == "Warning":
		snap.Phase, snap.Problem = PhaseProblem, "the drive reports a health problem ("+health+")"
	case status.TotalBytes > 0 && float64(status.FreeBytes) < lowSpaceFraction*float64(status.TotalBytes):
		snap.Phase, snap.Problem = PhaseProblem, "the drive is almost full"
	}
	a.publishIf(s, snap)
}

// stop ends the current session. A non-nil error means in-flight requests
// did not drain in time, so the volume may still be in use.
func (a *App) stop() error {
	a.mu.Lock()
	s := a.current
	a.current = nil
	a.mu.Unlock()
	if s == nil {
		return nil
	}
	return a.teardown(s)
}

func (a *App) teardown(s *session) error {
	s.cancel()
	<-s.started
	a.mu.Lock()
	ts := s.ts
	a.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	err := s.http.Shutdown(ctx)
	if err != nil {
		_ = s.http.Close()
	}
	if ts != nil {
		_ = ts.Close()
	}
	a.inhibitor.Release()
	return err
}

// Eject stops serving, then asks the OS to eject the volume. The root is
// ignored until it disappears so the next scan does not pick it back up.
func (a *App) Eject() error {
	a.mu.Lock()
	s := a.current
	a.mu.Unlock()
	if s == nil {
		return errors.New("no recovery drive is connected")
	}
	root := s.drive.Root
	a.mu.Lock()
	a.ejected[root] = true
	a.mu.Unlock()
	err := a.stop()
	a.publish(Snapshot{Phase: PhaseNoDrive})
	if err == nil {
		err = platform.Eject(root)
	}
	if err != nil {
		a.mu.Lock()
		delete(a.ejected, root)
		a.mu.Unlock()
	}
	return err
}

func (a *App) isEjected(root string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.ejected[root]
}

func (a *App) forgetEjected(present []string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for root := range a.ejected {
		found := false
		for _, p := range present {
			if p == root {
				found = true
				break
			}
		}
		if !found {
			delete(a.ejected, root)
		}
	}
}

// track keeps the sleep inhibitor held and counts the request as in flight
// until its handler returns, however long the body takes to transfer.
func (a *App) track(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		a.mu.Lock()
		a.inflight++
		a.mu.Unlock()
		a.inhibitor.Hold()
		defer func() {
			a.mu.Lock()
			a.inflight--
			a.lastBusy = time.Now()
			a.mu.Unlock()
		}()
		next.ServeHTTP(w, r)
	})
}

func (a *App) markBusy() {
	a.mu.Lock()
	a.lastBusy = time.Now()
	a.mu.Unlock()
	a.inhibitor.Hold()
}

func (a *App) awakeLoop(ctx context.Context) {
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			a.inhibitor.Release()
			return
		case <-ticker.C:
			a.mu.Lock()
			idle := a.inflight == 0 && !a.lastBusy.IsZero() && time.Since(a.lastBusy) > awakeAfterRequest
			if idle {
				a.lastBusy = time.Time{}
			}
			a.mu.Unlock()
			if idle {
				a.inhibitor.Release()
			}
		}
	}
}

func (a *App) publish(s Snapshot) { a.publishIf(nil, s) }

// publishIf drops the snapshot unless owner is still the current session, so a
// slow refresh cannot overwrite the state an eject or stop already published.
func (a *App) publishIf(owner *session, s Snapshot) {
	s.CheckedAt = time.Now().UTC()
	a.mu.Lock()
	if owner != nil && a.current != owner {
		a.mu.Unlock()
		return
	}
	s.Session = a.current != nil
	changed := a.snap.Phase != s.Phase || a.snap.Problem != s.Problem
	a.snap = s
	listeners := append([]func(Snapshot){}, a.listeners...)
	a.mu.Unlock()
	if changed {
		log.Printf("state: %s %s", s.Phase, s.Problem)
	}
	for _, fn := range listeners {
		fn(s)
	}
}

type Diagnostics struct {
	App     string   `json:"app"`
	Version string   `json:"version"`
	OS      string   `json:"os"`
	State   Snapshot `json:"state"`
}

func (a *App) Diagnostics() Diagnostics {
	return Diagnostics{App: "recovery-drive", Version: a.opts.Version,
		OS: runtime.GOOS + "/" + runtime.GOARCH, State: a.Snapshot()}
}

func (a *App) heartbeatLoop(ctx context.Context) {
	client := &http.Client{Timeout: 15 * time.Second}
	ticker := time.NewTicker(heartbeatCheck)
	defer ticker.Stop()
	var reported *session
	var lastSent time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		a.mu.Lock()
		s := a.current
		a.mu.Unlock()
		// The destination lives in the drive's own config, so the departed
		// session is the only way to tell the status page the drive is gone.
		if s != reported && reported != nil {
			reportGone(ctx, client, a.Diagnostics(), reported)
			reported = nil
		}
		// A newly attached drive reports within one check, so the status
		// page does not read it as offline for a full interval.
		if s == nil || (s == reported && time.Since(lastSent) < heartbeatInterval) {
			continue
		}
		reported, lastSent = s, time.Now()
		snap := a.Snapshot()
		hb := s.config.Heartbeat
		if hb.BetterStackURL != "" && snap.Phase == PhaseConnected {
			send(ctx, client, http.MethodGet, hb.BetterStackURL, "", nil)
		}
		if hb.ControlPlaneURL != "" {
			body, _ := json.Marshal(a.Diagnostics())
			send(ctx, client, http.MethodPost, hb.ControlPlaneURL, hb.ControlPlaneToken, body)
		}
	}
}

// reportGone posts the state of a drive whose session ended: the current
// snapshot when it still names that drive (a problem awaiting retry), else
// no-drive.
func reportGone(ctx context.Context, client *http.Client, diag Diagnostics, s *session) {
	hb := s.config.Heartbeat
	if hb.ControlPlaneURL == "" {
		return
	}
	id := s.drive.Identity.DriveID
	if diag.State.DriveID != id {
		diag.State = Snapshot{Phase: PhaseNoDrive, DriveID: id, CheckedAt: time.Now().UTC()}
	}
	body, _ := json.Marshal(diag)
	send(ctx, client, http.MethodPost, hb.ControlPlaneURL, hb.ControlPlaneToken, body)
}

func send(ctx context.Context, client *http.Client, method, url, token string, body []byte) {
	var reader io.Reader
	if body != nil {
		reader = strings.NewReader(string(body))
	}
	req, err := http.NewRequestWithContext(ctx, method, url, reader)
	if err != nil {
		log.Printf("heartbeat: %v", err)
		return
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := client.Do(req)
	if err != nil {
		log.Printf("heartbeat %s: %v", req.URL.Host, err)
		return
	}
	_ = resp.Body.Close()
	if resp.StatusCode >= 300 {
		log.Printf("heartbeat %s: HTTP %d", req.URL.Host, resp.StatusCode)
	}
}
