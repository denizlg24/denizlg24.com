package grant_test

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/denizlg24/recovery-drive/internal/grant"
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

func (s signer) envelope(t *testing.T, namespace string, g grant.Grant) grant.Envelope {
	t.Helper()
	payload, err := json.Marshal(g)
	if err != nil {
		t.Fatal(err)
	}
	return grant.Envelope{
		Payload:   base64.StdEncoding.EncodeToString(payload),
		Signature: s.sign(t, namespace, payload),
	}
}

const driveID = "recovery-test"

var issued = time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)

func baseGrant() grant.Grant {
	return grant.Grant{
		Version:   1,
		DriveID:   driveID,
		IssuedAt:  issued,
		ExpiresAt: issued.Add(time.Hour),
		Nonce:     "c0ffee-1234",
	}
}

func mustAccept(t *testing.T, env grant.Envelope, keys []ssh.PublicKey, id string, now time.Time) grant.Grant {
	t.Helper()
	g, err := grant.Verify(env, keys, id, now)
	if err != nil {
		t.Fatalf("expected grant to be accepted at %v, got %v", now, err)
	}
	return g
}

func mustReject(t *testing.T, env grant.Envelope, keys []ssh.PublicKey, id string, now time.Time) {
	t.Helper()
	if _, err := grant.Verify(env, keys, id, now); err == nil {
		t.Fatalf("expected grant to be rejected at %v", now)
	}
}

func TestVerifyAcceptsValidGrantAndReturnsItsFields(t *testing.T) {
	o := newSigner(t)
	want := baseGrant()
	env := o.envelope(t, grant.Namespace, want)
	got := mustAccept(t, env, []ssh.PublicKey{o.pub}, driveID, issued.Add(10*time.Minute))
	if got.Version != 1 || got.DriveID != driveID || got.Nonce != want.Nonce {
		t.Errorf("got %+v, want %+v", got, want)
	}
	if !got.IssuedAt.Equal(want.IssuedAt) || !got.ExpiresAt.Equal(want.ExpiresAt) {
		t.Errorf("times = %v..%v, want %v..%v", got.IssuedAt, got.ExpiresAt, want.IssuedAt, want.ExpiresAt)
	}
}

func TestVerifyAcceptsHandWrittenRFC3339Payload(t *testing.T) {
	o := newSigner(t)
	payload := []byte(`{"version":1,"driveId":"recovery-test","issuedAt":"2026-12-03T10:00:00Z","expiresAt":"2026-12-03T11:00:00Z","nonce":"n-1"}`)
	env := grant.Envelope{
		Payload:   base64.StdEncoding.EncodeToString(payload),
		Signature: o.sign(t, grant.Namespace, payload),
	}
	g := mustAccept(t, env, []ssh.PublicKey{o.pub}, driveID, issued.Add(time.Minute))
	if g.Nonce != "n-1" || !g.ExpiresAt.Equal(issued.Add(time.Hour)) {
		t.Errorf("unexpected grant %+v", g)
	}
}

func TestVerifyAcceptsSignerAmongSeveralOwnerKeys(t *testing.T) {
	a := newSigner(t)
	b := newSigner(t)
	env := b.envelope(t, grant.Namespace, baseGrant())
	mustAccept(t, env, []ssh.PublicKey{a.pub, b.pub}, driveID, issued)
}

func TestVerifyAcceptsExactlyMaxDuration(t *testing.T) {
	o := newSigner(t)
	g := baseGrant()
	g.ExpiresAt = g.IssuedAt.Add(grant.MaxDuration)
	env := o.envelope(t, grant.Namespace, g)
	mustAccept(t, env, []ssh.PublicKey{o.pub}, driveID, issued.Add(time.Hour))
}

func TestVerifyRejectsDurationOneSecondOverMax(t *testing.T) {
	o := newSigner(t)
	g := baseGrant()
	g.ExpiresAt = g.IssuedAt.Add(grant.MaxDuration + time.Second)
	env := o.envelope(t, grant.Namespace, g)
	mustReject(t, env, []ssh.PublicKey{o.pub}, driveID, issued.Add(time.Hour))
}

func TestMaxDurationIsTwelveHours(t *testing.T) {
	if grant.MaxDuration != 12*time.Hour {
		t.Fatalf("MaxDuration = %v, want 12h", grant.MaxDuration)
	}
}

func TestVerifyRejectsEmptyOwnerKeyList(t *testing.T) {
	o := newSigner(t)
	env := o.envelope(t, grant.Namespace, baseGrant())
	mustReject(t, env, nil, driveID, issued)
	mustReject(t, env, []ssh.PublicKey{}, driveID, issued)
}

func TestVerifyRejectsSignatureByAnotherKey(t *testing.T) {
	o := newSigner(t)
	other := newSigner(t)
	env := other.envelope(t, grant.Namespace, baseGrant())
	mustReject(t, env, []ssh.PublicKey{o.pub}, driveID, issued)
}

func TestVerifyRejectsGrantSignedInMarkerNamespace(t *testing.T) {
	o := newSigner(t)
	env := o.envelope(t, "deniz-recovery-drive", baseGrant())
	mustReject(t, env, []ssh.PublicKey{o.pub}, driveID, issued)
}

func TestVerifyRejectsGrantForAnotherDrive(t *testing.T) {
	o := newSigner(t)
	env := o.envelope(t, grant.Namespace, baseGrant())
	mustReject(t, env, []ssh.PublicKey{o.pub}, "recovery-other", issued)
}

func TestVerifyRejectsEmptyNonce(t *testing.T) {
	o := newSigner(t)
	g := baseGrant()
	g.Nonce = ""
	env := o.envelope(t, grant.Namespace, g)
	mustReject(t, env, []ssh.PublicKey{o.pub}, driveID, issued)
}

func TestVerifyRejectsVersionTwo(t *testing.T) {
	o := newSigner(t)
	g := baseGrant()
	g.Version = 2
	env := o.envelope(t, grant.Namespace, g)
	mustReject(t, env, []ssh.PublicKey{o.pub}, driveID, issued)
}

func TestVerifyRejectsExpiryNotAfterIssue(t *testing.T) {
	o := newSigner(t)
	for name, exp := range map[string]time.Time{
		"equal":  issued,
		"before": issued.Add(-time.Minute),
	} {
		t.Run(name, func(t *testing.T) {
			g := baseGrant()
			g.ExpiresAt = exp
			env := o.envelope(t, grant.Namespace, g)
			mustReject(t, env, []ssh.PublicKey{o.pub}, driveID, issued.Add(-time.Minute))
			mustReject(t, env, []ssh.PublicKey{o.pub}, driveID, issued)
		})
	}
}

func TestVerifyWindowBoundaries(t *testing.T) {
	o := newSigner(t)
	g := baseGrant()
	env := o.envelope(t, grant.Namespace, g)
	keys := []ssh.PublicKey{o.pub}
	cases := []struct {
		name   string
		now    time.Time
		accept bool
	}{
		{"four minutes before issue", g.IssuedAt.Add(-4 * time.Minute), true},
		{"exactly five minutes before issue", g.IssuedAt.Add(-5 * time.Minute), true},
		{"five minutes and one second before issue", g.IssuedAt.Add(-5*time.Minute - time.Second), false},
		{"an hour before issue", g.IssuedAt.Add(-time.Hour), false},
		{"at issue", g.IssuedAt, true},
		{"one second before expiry", g.ExpiresAt.Add(-time.Second), true},
		{"exactly at expiry", g.ExpiresAt, false},
		{"after expiry", g.ExpiresAt.Add(time.Second), false},
		{"a day after expiry", g.ExpiresAt.Add(24 * time.Hour), false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if tc.accept {
				mustAccept(t, env, keys, driveID, tc.now)
			} else {
				mustReject(t, env, keys, driveID, tc.now)
			}
		})
	}
}

func TestVerifyRejectsPayloadNotMatchingSignature(t *testing.T) {
	o := newSigner(t)
	env := o.envelope(t, grant.Namespace, baseGrant())
	g := baseGrant()
	g.ExpiresAt = g.IssuedAt.Add(2 * time.Hour)
	tampered, err := json.Marshal(g)
	if err != nil {
		t.Fatal(err)
	}
	env.Payload = base64.StdEncoding.EncodeToString(tampered)
	mustReject(t, env, []ssh.PublicKey{o.pub}, driveID, issued)
}

func TestVerifyRejectsMalformedEnvelope(t *testing.T) {
	o := newSigner(t)
	good := o.envelope(t, grant.Namespace, baseGrant())
	notJSON := []byte("version=1")
	cases := map[string]grant.Envelope{
		"payload not base64": {Payload: "!!!not-base64!!!", Signature: good.Signature},
		"empty signature":    {Payload: good.Payload, Signature: ""},
		"garbage signature":  {Payload: good.Payload, Signature: "nope"},
		"payload not JSON":   {Payload: base64.StdEncoding.EncodeToString(notJSON), Signature: o.sign(t, grant.Namespace, notJSON)},
		"empty envelope":     {},
	}
	for name, env := range cases {
		t.Run(name, func(t *testing.T) {
			mustReject(t, env, []ssh.PublicKey{o.pub}, driveID, issued)
		})
	}
}
