// Package drive reads what enrolment wrote onto a recovery drive.
package drive

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/denizlg24/recovery-drive/internal/sshsig"
)

const (
	MarkerFile      = ".deniz-recovery-drive"
	MarkerNamespace = "deniz-recovery-drive"
	appDir          = ".recovery-drive"
	ResticDir       = "restic"
)

// Repositories are the only repository names served; anything else is refused
// so nobody can create stray repositories on the drive.
var Repositories = []string{"pi", "forge", "pi-archive"}

var driveIDPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{2,62}$`)

type Identity struct {
	Version    int       `json:"version"`
	DriveID    string    `json:"driveId"`
	EnrolledAt time.Time `json:"enrolledAt"`
}

type markerEnvelope struct {
	Payload   string `json:"payload"`
	Signature string `json:"signature"`
}

var ErrNoMarker = errors.New("no recovery drive marker")

// Drive is a mounted volume whose marker verified against the trusted keys.
type Drive struct {
	Root     string
	Identity Identity
}

func (d Drive) AppDir() string       { return filepath.Join(d.Root, appDir) }
func (d Drive) ResticRoot() string   { return filepath.Join(d.Root, ResticDir) }
func (d Drive) TailscaleDir() string { return filepath.Join(d.AppDir(), "tailscale") }
func (d Drive) ConfigPath() string   { return filepath.Join(d.AppDir(), "config.json") }
func (d Drive) StatePath() string    { return filepath.Join(d.AppDir(), "state.json") }
func (d Drive) ManifestDir(repo string) string {
	return filepath.Join(d.ResticRoot(), repo, "ready")
}

// Open returns ErrNoMarker when root carries no marker at all, and another
// error when a marker is present but does not verify.
func Open(root string, trusted []ssh.PublicKey) (Drive, error) {
	raw, err := os.ReadFile(filepath.Join(root, MarkerFile))
	if errors.Is(err, os.ErrNotExist) {
		return Drive{}, ErrNoMarker
	}
	if err != nil {
		return Drive{}, fmt.Errorf("read marker: %w", err)
	}
	var env markerEnvelope
	if err := json.Unmarshal(raw, &env); err != nil {
		return Drive{}, fmt.Errorf("marker is not valid JSON: %w", err)
	}
	payload, err := base64.StdEncoding.DecodeString(env.Payload)
	if err != nil {
		return Drive{}, fmt.Errorf("marker payload: %w", err)
	}
	if len(trusted) == 0 {
		return Drive{}, errors.New("no trusted signing key is configured")
	}
	if err := sshsig.Verify(trusted, MarkerNamespace, payload, []byte(env.Signature)); err != nil {
		return Drive{}, fmt.Errorf("marker signature: %w", err)
	}
	var id Identity
	if err := json.Unmarshal(payload, &id); err != nil {
		return Drive{}, fmt.Errorf("marker identity: %w", err)
	}
	if id.Version != 1 || !driveIDPattern.MatchString(id.DriveID) {
		return Drive{}, fmt.Errorf("marker identity is malformed")
	}
	return Drive{Root: root, Identity: id}, nil
}

type Config struct {
	Tailnet struct {
		AuthKey    string `json:"authKey"`
		Hostname   string `json:"hostname"`
		ControlURL string `json:"controlUrl,omitempty"`
	} `json:"tailnet"`
	Port      int `json:"port"`
	Heartbeat struct {
		BetterStackURL    string `json:"betterStackUrl,omitempty"`
		ControlPlaneURL   string `json:"controlPlaneUrl,omitempty"`
		ControlPlaneToken string `json:"controlPlaneToken,omitempty"`
	} `json:"heartbeat"`
}

func (d Drive) LoadConfig() (Config, error) {
	var cfg Config
	raw, err := os.ReadFile(d.ConfigPath())
	if err != nil {
		return cfg, fmt.Errorf("read drive config: %w", err)
	}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return cfg, fmt.Errorf("drive config: %w", err)
	}
	if cfg.Tailnet.Hostname == "" {
		cfg.Tailnet.Hostname = "recovery-drive"
	}
	if cfg.Port == 0 {
		cfg.Port = 8000
	}
	return cfg, nil
}

// State survives restarts so the tray can say when the last backup arrived.
type State struct {
	LastSnapshot map[string]time.Time `json:"lastSnapshot"`
}

func (d Drive) LoadState() State {
	st := State{LastSnapshot: map[string]time.Time{}}
	raw, err := os.ReadFile(d.StatePath())
	if err != nil {
		return st
	}
	_ = json.Unmarshal(raw, &st)
	if st.LastSnapshot == nil {
		st.LastSnapshot = map[string]time.Time{}
	}
	return st
}

func (d Drive) SaveState(st State) error {
	raw, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	tmp := d.StatePath() + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, d.StatePath()); err != nil {
		return err
	}
	_ = os.Remove(filepath.Join(d.AppDir(), "._state.json"))
	return nil
}
