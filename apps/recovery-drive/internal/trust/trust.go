// Package trust carries the public keys compiled into the app: Forge's DR
// signing key, which signs drive markers, and the owner's maintenance key,
// which signs grants. They are separate so Forge can never lift append-only.
package trust

import (
	_ "embed"

	"golang.org/x/crypto/ssh"

	"github.com/denizlg24/recovery-drive/internal/sshsig"
)

//go:embed forge-dr.pub
var forgeDR []byte

//go:embed owner.pub
var owner []byte

func ForgeDR() ([]ssh.PublicKey, error) { return sshsig.ParseKeys(forgeDR) }

// Owner returns no keys until the owner's maintenance key is committed, and
// with no keys every grant is refused.
func Owner() ([]ssh.PublicKey, error) { return sshsig.ParseKeys(owner) }
