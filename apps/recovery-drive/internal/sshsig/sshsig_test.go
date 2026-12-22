package sshsig_test

import (
	"bytes"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/denizlg24/recovery-drive/internal/sshsig"
	"golang.org/x/crypto/ssh"
)

type signer struct {
	privPath string
	pub      ssh.PublicKey
	pubLine  []byte
}

func newSigner(t *testing.T) signer {
	t.Helper()
	dir := t.TempDir()
	priv := filepath.Join(dir, "key")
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
	return signer{privPath: priv, pub: pub, pubLine: bytes.TrimSpace(line)}
}

func (s signer) sign(t *testing.T, namespace string, message []byte) []byte {
	t.Helper()
	dir := t.TempDir()
	msgPath := filepath.Join(dir, "msg")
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

const ns = "deniz-test-namespace"

var message = []byte("completion manifest for pi, 2026-12-03\n")

func TestVerifyAcceptsValidSignatureByTrustedKey(t *testing.T) {
	s := newSigner(t)
	sig := s.sign(t, ns, message)
	if err := sshsig.Verify([]ssh.PublicKey{s.pub}, ns, message, sig); err != nil {
		t.Fatalf("expected valid signature to verify, got %v", err)
	}
}

func TestVerifyAcceptsSignerAnywhereInTrustedList(t *testing.T) {
	other := newSigner(t)
	s := newSigner(t)
	sig := s.sign(t, ns, message)
	if err := sshsig.Verify([]ssh.PublicKey{other.pub, s.pub}, ns, message, sig); err != nil {
		t.Fatalf("expected signature by second trusted key to verify, got %v", err)
	}
}

func TestVerifyRejectsUntrustedKey(t *testing.T) {
	trusted := newSigner(t)
	attacker := newSigner(t)
	sig := attacker.sign(t, ns, message)
	err := sshsig.Verify([]ssh.PublicKey{trusted.pub}, ns, message, sig)
	if err == nil {
		t.Fatal("expected error for signature by untrusted key")
	}
	if !errors.Is(err, sshsig.ErrUntrustedKey) {
		t.Fatalf("expected ErrUntrustedKey, got %v", err)
	}
}

func TestVerifyRejectsWrongNamespace(t *testing.T) {
	s := newSigner(t)
	sig := s.sign(t, "some-other-namespace", message)
	err := sshsig.Verify([]ssh.PublicKey{s.pub}, ns, message, sig)
	if err == nil {
		t.Fatal("expected error for wrong namespace")
	}
	if !errors.Is(err, sshsig.ErrNamespace) {
		t.Fatalf("expected ErrNamespace, got %v", err)
	}
}

func TestVerifyRejectsMessageAlteredByOneByte(t *testing.T) {
	s := newSigner(t)
	sig := s.sign(t, ns, message)
	altered := bytes.Clone(message)
	altered[0] ^= 0x01
	if err := sshsig.Verify([]ssh.PublicKey{s.pub}, ns, altered, sig); err == nil {
		t.Fatal("expected error for altered message")
	}
}

func TestVerifyRejectsMessageWithAppendedByte(t *testing.T) {
	s := newSigner(t)
	sig := s.sign(t, ns, message)
	extended := append(bytes.Clone(message), 'x')
	if err := sshsig.Verify([]ssh.PublicKey{s.pub}, ns, extended, sig); err == nil {
		t.Fatal("expected error for message with an extra byte")
	}
}

func TestVerifyRejectsGarbageArmor(t *testing.T) {
	s := newSigner(t)
	cases := map[string][]byte{
		"empty":       nil,
		"plain text":  []byte("this is not a signature at all"),
		"bad base64":  []byte("-----BEGIN SSH SIGNATURE-----\n!!!!not base64!!!!\n-----END SSH SIGNATURE-----\n"),
		"empty block": []byte("-----BEGIN SSH SIGNATURE-----\n-----END SSH SIGNATURE-----\n"),
	}
	for name, armored := range cases {
		t.Run(name, func(t *testing.T) {
			if err := sshsig.Verify([]ssh.PublicKey{s.pub}, ns, message, armored); err == nil {
				t.Fatal("expected error for garbage armor")
			}
		})
	}
}

func TestVerifyRejectsBlockThatIsNotAnSSHSignature(t *testing.T) {
	s := newSigner(t)
	sig := s.sign(t, ns, message)
	relabelled := []byte(strings.ReplaceAll(string(sig), "SSH SIGNATURE", "PUBLIC KEY"))
	if err := sshsig.Verify([]ssh.PublicKey{s.pub}, ns, message, relabelled); err == nil {
		t.Fatal("expected error for a PEM block that is not an SSH SIGNATURE")
	}
}

func TestVerifyRejectsTruncatedSignature(t *testing.T) {
	s := newSigner(t)
	sig := s.sign(t, ns, message)
	lines := strings.Split(strings.TrimSpace(string(sig)), "\n")
	truncated := strings.Join([]string{lines[0], lines[1], lines[len(lines)-1]}, "\n") + "\n"
	if err := sshsig.Verify([]ssh.PublicKey{s.pub}, ns, message, []byte(truncated)); err == nil {
		t.Fatal("expected error for truncated signature blob")
	}
}

func TestVerifyRejectsEmptyTrustedList(t *testing.T) {
	s := newSigner(t)
	sig := s.sign(t, ns, message)
	if err := sshsig.Verify(nil, ns, message, sig); err == nil {
		t.Fatal("expected error with nil trusted list")
	}
	if err := sshsig.Verify([]ssh.PublicKey{}, ns, message, sig); err == nil {
		t.Fatal("expected error with empty trusted list")
	}
}

func TestParseKeysReadsAuthorizedKeysAndAllowedSignersLines(t *testing.T) {
	a := newSigner(t)
	b := newSigner(t)
	c := newSigner(t)
	text := strings.Join([]string{
		"# owner keys",
		"",
		string(a.pubLine),
		"   ",
		"owner@denizlg24 " + string(b.pubLine),
		"# trailing comment",
		strings.Join(strings.Fields(string(c.pubLine))[:2], " "),
		"",
	}, "\n")

	keys, err := sshsig.ParseKeys([]byte(text))
	if err != nil {
		t.Fatalf("ParseKeys: %v", err)
	}
	want := []ssh.PublicKey{a.pub, b.pub, c.pub}
	if len(keys) != len(want) {
		t.Fatalf("expected %d keys, got %d", len(want), len(keys))
	}
	for i := range want {
		if !bytes.Equal(keys[i].Marshal(), want[i].Marshal()) {
			t.Errorf("key %d does not match the key on line %d", i, i)
		}
	}
}

func TestParseKeysEmptyInputYieldsNoKeys(t *testing.T) {
	keys, err := sshsig.ParseKeys(nil)
	if err != nil {
		t.Fatalf("expected no error for empty input, got %v", err)
	}
	if len(keys) != 0 {
		t.Fatalf("expected zero keys, got %d", len(keys))
	}
}

func TestParseKeysOnlyCommentsAndBlanksYieldsNoKeys(t *testing.T) {
	keys, err := sshsig.ParseKeys([]byte("# a\n\n# b\n\n"))
	if err != nil {
		t.Fatalf("expected no error, got %v", err)
	}
	if len(keys) != 0 {
		t.Fatalf("expected zero keys, got %d", len(keys))
	}
}

func TestParseKeysRejectsUnparseableLine(t *testing.T) {
	a := newSigner(t)
	text := string(a.pubLine) + "\nthis is not a key line\n"
	if _, err := sshsig.ParseKeys([]byte(text)); err == nil {
		t.Fatal("expected error for unparseable line")
	}
}

func TestParseKeysRejectsCorruptKeyMaterial(t *testing.T) {
	if _, err := sshsig.ParseKeys([]byte("ssh-ed25519 AAAAnotreallyakey comment\n")); err == nil {
		t.Fatal("expected error for corrupt key material")
	}
}

func TestParsedKeysVerifySignatures(t *testing.T) {
	s := newSigner(t)
	keys, err := sshsig.ParseKeys(append([]byte("owner "), s.pubLine...))
	if err != nil {
		t.Fatal(err)
	}
	sig := s.sign(t, ns, message)
	if err := sshsig.Verify(keys, ns, message, sig); err != nil {
		t.Fatalf("expected signature to verify against parsed allowed_signers key, got %v", err)
	}
}
