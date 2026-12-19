// Package grant verifies maintenance grants: short-lived permissions, signed
// by the owner's key, that lift append-only so a prune can delete.
package grant

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/denizlg24/recovery-drive/internal/sshsig"
)

const (
	Namespace   = "deniz-recovery-drive-maintenance"
	MaxDuration = 12 * time.Hour
	clockSkew   = 5 * time.Minute
)

type Grant struct {
	Version   int       `json:"version"`
	DriveID   string    `json:"driveId"`
	IssuedAt  time.Time `json:"issuedAt"`
	ExpiresAt time.Time `json:"expiresAt"`
	Nonce     string    `json:"nonce"`
}

// Envelope is what the owner's Mac posts: the payload bytes exactly as signed.
type Envelope struct {
	Payload   string `json:"payload"`
	Signature string `json:"signature"`
}

// Verify accepts a grant only for this drive, signed by an owner key, inside
// its window, and no longer than MaxDuration.
func Verify(env Envelope, owner []ssh.PublicKey, driveID string, now time.Time) (Grant, error) {
	if len(owner) == 0 {
		return Grant{}, errors.New("no owner key is configured; maintenance is disabled")
	}
	payload, err := base64.StdEncoding.DecodeString(env.Payload)
	if err != nil {
		return Grant{}, fmt.Errorf("grant payload: %w", err)
	}
	if err := sshsig.Verify(owner, Namespace, payload, []byte(env.Signature)); err != nil {
		return Grant{}, fmt.Errorf("grant signature: %w", err)
	}
	var g Grant
	if err := json.Unmarshal(payload, &g); err != nil {
		return Grant{}, fmt.Errorf("grant: %w", err)
	}
	switch {
	case g.Version != 1:
		return Grant{}, errors.New("unsupported grant version")
	case g.DriveID != driveID:
		return Grant{}, errors.New("grant is for another drive")
	case g.Nonce == "":
		return Grant{}, errors.New("grant has no nonce")
	case !g.ExpiresAt.After(g.IssuedAt):
		return Grant{}, errors.New("grant expires before it is issued")
	case g.ExpiresAt.Sub(g.IssuedAt) > MaxDuration:
		return Grant{}, fmt.Errorf("grant is longer than %s", MaxDuration)
	case now.Before(g.IssuedAt.Add(-clockSkew)):
		return Grant{}, errors.New("grant is not valid yet")
	case !now.Before(g.ExpiresAt):
		return Grant{}, errors.New("grant has expired")
	}
	return g, nil
}
