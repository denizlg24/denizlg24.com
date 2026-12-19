// Package sshsig verifies signatures made by `ssh-keygen -Y sign`, the format
// the DR tooling already uses for completion manifests.
package sshsig

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/pem"
	"errors"
	"fmt"
	"hash"
	"os"
	"strings"

	"golang.org/x/crypto/ssh"
)

const magic = "SSHSIG"

var (
	ErrUntrustedKey = errors.New("signature is from an untrusted key")
	ErrNamespace    = errors.New("signature namespace does not match")
)

type envelope struct {
	Version       uint32
	PublicKey     []byte
	Namespace     string
	Reserved      string
	HashAlgorithm string
	Signature     []byte
}

type signedData struct {
	Magic         [6]byte
	Namespace     string
	Reserved      string
	HashAlgorithm string
	Hash          []byte
}

// Verify checks an armored SSH signature over message, made in namespace by
// one of the trusted keys.
func Verify(trusted []ssh.PublicKey, namespace string, message []byte, armored []byte) error {
	block, _ := pem.Decode(armored)
	if block == nil || block.Type != "SSH SIGNATURE" {
		return errors.New("not an armored SSH signature")
	}
	raw := block.Bytes
	if len(raw) < len(magic) || string(raw[:len(magic)]) != magic {
		return errors.New("missing SSHSIG preamble")
	}
	var env envelope
	if err := ssh.Unmarshal(raw[len(magic):], &env); err != nil {
		return fmt.Errorf("decode signature: %w", err)
	}
	if env.Version != 1 {
		return fmt.Errorf("unsupported signature version %d", env.Version)
	}
	if env.Namespace != namespace {
		return ErrNamespace
	}
	signer, err := ssh.ParsePublicKey(env.PublicKey)
	if err != nil {
		return fmt.Errorf("decode signer key: %w", err)
	}
	if !isTrusted(trusted, signer) {
		return ErrUntrustedKey
	}
	var h hash.Hash
	switch env.HashAlgorithm {
	case "sha512":
		h = sha512.New()
	case "sha256":
		h = sha256.New()
	default:
		return fmt.Errorf("unsupported hash %q", env.HashAlgorithm)
	}
	h.Write(message)
	payload := signedData{Namespace: env.Namespace, Reserved: env.Reserved, HashAlgorithm: env.HashAlgorithm, Hash: h.Sum(nil)}
	copy(payload.Magic[:], magic)
	sig := new(ssh.Signature)
	if err := ssh.Unmarshal(env.Signature, sig); err != nil {
		return fmt.Errorf("decode signature blob: %w", err)
	}
	return signer.Verify(ssh.Marshal(payload), sig)
}

func isTrusted(trusted []ssh.PublicKey, key ssh.PublicKey) bool {
	wire := key.Marshal()
	for _, t := range trusted {
		if bytes.Equal(t.Marshal(), wire) {
			return true
		}
	}
	return false
}

// ParseKeys reads public keys from authorized_keys or allowed_signers text.
// allowed_signers lines carry a principal before the key; it is skipped.
func ParseKeys(text []byte) ([]ssh.PublicKey, error) {
	var keys []ssh.PublicKey
	scanner := bufio.NewScanner(bytes.NewReader(text))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		key, _, _, _, err := ssh.ParseAuthorizedKey([]byte(line))
		if err != nil {
			fields := strings.Fields(line)
			if len(fields) < 2 {
				return nil, fmt.Errorf("unparseable key line %q", line)
			}
			key, _, _, _, err = ssh.ParseAuthorizedKey([]byte(strings.Join(fields[1:], " ")))
			if err != nil {
				return nil, fmt.Errorf("unparseable key line %q: %w", line, err)
			}
		}
		keys = append(keys, key)
	}
	return keys, scanner.Err()
}

func ReadKeys(path string) ([]ssh.PublicKey, error) {
	text, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return ParseKeys(text)
}
