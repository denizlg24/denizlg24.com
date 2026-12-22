package main_test

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

const (
	cardMarker = "denizlg24.com"
	// patience bounds anything that should happen promptly. It stays well below
	// the 30s default IDLE_TIMEOUT, so a timeout can never pass for promptness.
	patience = 10 * time.Second
)

var binary string

func TestMain(m *testing.M) {
	os.Exit(buildAndRun(m))
}

func buildAndRun(m *testing.M) int {
	dir, err := os.MkdirTemp("", "ssh-server-test-")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	defer os.RemoveAll(dir)

	binary = filepath.Join(dir, "ssh-server")
	if out, err := exec.Command("go", "build", "-o", binary, ".").CombinedOutput(); err != nil {
		fmt.Fprintf(os.Stderr, "go build: %v\n%s", err, out)
		return 1
	}
	return m.Run()
}

type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

type env map[string]string

func command(dir string, vars env) *exec.Cmd {
	cmd := exec.Command(binary)
	cmd.Dir = dir
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + dir}
	for name, value := range vars {
		cmd.Env = append(cmd.Env, name+"="+value)
	}
	return cmd
}

type server struct {
	addr   string
	port   string
	cmd    *exec.Cmd
	log    *lockedBuffer
	exited chan struct{}
}

func freePort(t *testing.T) string {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	_, port, err := net.SplitHostPort(listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	return port
}

// startServer runs the binary in dir on a free localhost port and returns once
// it greets clients. Another process can take the port between picking and
// binding it, so that one failure is retried.
func startServer(t *testing.T, dir string, vars env) *server {
	t.Helper()
	for range 5 {
		s := launch(t, dir, vars)
		if s.waitReady() {
			return s
		}
		s.kill()
		if !strings.Contains(s.log.String(), "address already in use") {
			t.Fatalf("server did not start serving; output:\n%s", s.log)
		}
	}
	t.Fatal("no free port after 5 attempts")
	return nil
}

func start(t *testing.T, vars env) *server {
	t.Helper()
	dir := t.TempDir()
	merged := env{"HOST_KEY_PATH": filepath.Join(dir, "host_key")}
	for name, value := range vars {
		merged[name] = value
	}
	return startServer(t, dir, merged)
}

func launch(t *testing.T, dir string, vars env) *server {
	t.Helper()
	port := freePort(t)
	merged := env{"HOST": "127.0.0.1", "PORT": port}
	for name, value := range vars {
		merged[name] = value
	}
	s := &server{
		addr:   net.JoinHostPort("127.0.0.1", port),
		port:   port,
		cmd:    command(dir, merged),
		log:    &lockedBuffer{},
		exited: make(chan struct{}),
	}
	s.cmd.Stdout = s.log
	s.cmd.Stderr = s.log
	if err := s.cmd.Start(); err != nil {
		t.Fatal(err)
	}
	go func() {
		defer close(s.exited)
		_ = s.cmd.Wait() // the outcome is read from ProcessState
	}()
	t.Cleanup(func() {
		s.kill()
		if t.Failed() {
			t.Logf("server output:\n%s", s.log)
		}
	})
	return s
}

func (s *server) waitReady() bool {
	deadline := time.Now().Add(2 * patience)
	for time.Now().Before(deadline) {
		select {
		case <-s.exited:
			return false
		default:
		}
		conn, err := net.DialTimeout("tcp", s.addr, time.Second)
		if err != nil {
			time.Sleep(20 * time.Millisecond)
			continue
		}
		err = readGreeting(conn, patience)
		conn.Close()
		if err == nil {
			return true
		}
	}
	return false
}

func (s *server) kill() {
	_ = s.cmd.Process.Kill() // fails only when it has already exited
	<-s.exited
}

func (s *server) terminate(t *testing.T) {
	t.Helper()
	if err := s.cmd.Process.Signal(syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	select {
	case <-s.exited:
	case <-time.After(patience):
		t.Fatalf("still running %v after SIGTERM", patience)
	}
	if code := s.cmd.ProcessState.ExitCode(); code != 0 {
		t.Fatalf("SIGTERM: got %v, want exit status 0", s.cmd.ProcessState)
	}
}

func (s *server) dialTCP(t *testing.T) net.Conn {
	t.Helper()
	conn, err := net.DialTimeout("tcp", s.addr, patience)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	return conn
}

func readGreeting(conn net.Conn, limit time.Duration) error {
	if err := conn.SetReadDeadline(time.Now().Add(limit)); err != nil {
		return err
	}
	greeting := make([]byte, 4)
	if _, err := io.ReadFull(conn, greeting); err != nil {
		return fmt.Errorf("reading SSH banner: %w", err)
	}
	if string(greeting) != "SSH-" {
		return fmt.Errorf("banner starts with %q, want \"SSH-\"", greeting)
	}
	return nil
}

func (s *server) hold(t *testing.T) net.Conn {
	t.Helper()
	conn := s.dialTCP(t)
	if err := readGreeting(conn, patience); err != nil {
		t.Fatal(err)
	}
	return conn
}

func requireQueued(t *testing.T, conn net.Conn) {
	t.Helper()
	if err := conn.SetReadDeadline(time.Now().Add(700 * time.Millisecond)); err != nil {
		t.Fatal(err)
	}
	got := make([]byte, 64)
	n, err := conn.Read(got)
	if n > 0 {
		t.Fatalf("client over the limit received %q, want nothing", got[:n])
	}
	if !errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatalf("client over the limit got %v, want to be kept waiting", err)
	}
}

func waitClosed(conn net.Conn, limit time.Duration) error {
	if err := conn.SetReadDeadline(time.Now().Add(limit)); err != nil {
		return err
	}
	_, err := io.Copy(io.Discard, conn)
	if errors.Is(err, os.ErrDeadlineExceeded) {
		return fmt.Errorf("server had not disconnected after %v", limit)
	}
	return nil
}

func requireAtLeast(t *testing.T, elapsed, timeout time.Duration) {
	t.Helper()
	if elapsed < timeout*9/10 {
		t.Fatalf("disconnected after %v, before the %v timeout", elapsed, timeout)
	}
}

type login struct {
	client  *ssh.Client
	hostKey ssh.PublicKey
}

func handshake(conn net.Conn, user string) (login, error) {
	var hostKey ssh.PublicKey
	config := &ssh.ClientConfig{
		User: user,
		HostKeyCallback: func(_ string, _ net.Addr, key ssh.PublicKey) error {
			hostKey = key
			return nil
		},
	}
	if err := conn.SetDeadline(time.Now().Add(patience)); err != nil {
		return login{}, err
	}
	sshConn, channels, requests, err := ssh.NewClientConn(conn, conn.RemoteAddr().String(), config)
	if err != nil {
		return login{}, err
	}
	if err := conn.SetDeadline(time.Time{}); err != nil {
		return login{}, err
	}
	return login{client: ssh.NewClient(sshConn, channels, requests), hostKey: hostKey}, nil
}

func (s *server) login(t *testing.T, user string) login {
	t.Helper()
	l, err := handshake(s.dialTCP(t), user)
	if err != nil {
		t.Fatalf("login as %q without credentials: %v", user, err)
	}
	t.Cleanup(func() { l.client.Close() })
	return l
}

type terminal struct{ width, height int }

type request struct {
	pty     *terminal
	command string
}

// runSession returns everything the server sent before it ended the session.
// Stdin stays open throughout, as it does for someone sitting at a terminal, so
// a server that waits for the client to hang up fails here.
func runSession(client *ssh.Client, req request) (string, error) {
	session, err := client.NewSession()
	if err != nil {
		return "", err
	}
	defer session.Close()

	var output lockedBuffer
	session.Stdout = &output
	session.Stderr = &output
	if _, err := session.StdinPipe(); err != nil {
		return "", err
	}
	if req.pty != nil {
		if err := session.RequestPty("xterm-256color", req.pty.height, req.pty.width, ssh.TerminalModes{}); err != nil {
			return "", fmt.Errorf("pty request: %w", err)
		}
	}
	if req.command == "" {
		err = session.Shell()
	} else {
		err = session.Start(req.command)
	}
	if err != nil {
		return output.String(), err
	}

	ended := make(chan error, 1)
	go func() { ended <- session.Wait() }()
	select {
	case err = <-ended:
	case <-time.After(patience):
		return output.String(), fmt.Errorf("session still open after %v", patience)
	}

	// The spec only promises that the session ends, not with which status.
	var status *ssh.ExitError
	var noStatus *ssh.ExitMissingError
	if err != nil && !errors.As(err, &status) && !errors.As(err, &noStatus) {
		return output.String(), err
	}
	return output.String(), nil
}

func requireCard(t *testing.T, client *ssh.Client, req request) string {
	t.Helper()
	output, err := runSession(client, req)
	if err != nil {
		t.Fatalf("session: %v; output so far:\n%s", err, output)
	}
	if !strings.Contains(output, cardMarker) {
		t.Fatalf("output does not contain %q:\n%q", cardMarker, output)
	}
	return output
}

func fetchCard(addr, user string) error {
	conn, err := net.DialTimeout("tcp", addr, patience)
	if err != nil {
		return err
	}
	defer conn.Close()
	l, err := handshake(conn, user)
	if err != nil {
		return err
	}
	defer l.client.Close()
	output, err := runSession(l.client, request{})
	if err != nil {
		return err
	}
	if !strings.Contains(output, cardMarker) {
		return fmt.Errorf("output does not contain %q: %q", cardMarker, output)
	}
	return nil
}

// keepBusy sends keepalives every 100ms until the connection drops and returns
// a channel that closes when it does.
func keepBusy(client *ssh.Client) <-chan struct{} {
	closed := make(chan struct{})
	go func() {
		defer close(closed)
		_ = client.Wait() // any reason for the disconnect counts
	}()
	go func() {
		for {
			if _, _, err := client.SendRequest("keepalive@openssh.com", true, nil); err != nil {
				return
			}
			time.Sleep(100 * time.Millisecond)
		}
	}()
	return closed
}

func TestAnyUserWithoutCredentialsGetsTheCard(t *testing.T) {
	t.Parallel()
	s := start(t, nil)
	for _, user := range []string{"visitor", "root", "", "José da Silva"} {
		t.Run(fmt.Sprintf("%q", user), func(t *testing.T) {
			t.Parallel()
			requireCard(t, s.login(t, user).client, request{})
		})
	}
}

func TestCardIsShownInAPTY(t *testing.T) {
	t.Parallel()
	s := start(t, nil)
	for name, size := range map[string]terminal{
		"standard terminal": {80, 24},
		"wide terminal":     {200, 60},
		"unknown size":      {0, 0},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			requireCard(t, s.login(t, "visitor").client, request{pty: &size})
		})
	}
}

func TestRequestedCommandsAreNeverRun(t *testing.T) {
	t.Parallel()
	s := start(t, nil)
	for _, tc := range []struct{ command, evidence string }{
		{"id", "uid="},
		{"echo pwned", "pwned"},
		{"sh -c 'echo $((6*7000007))'", "42000042"},
	} {
		for _, pty := range []*terminal{nil, {80, 24}} {
			t.Run(fmt.Sprintf("%s pty=%t", tc.command, pty != nil), func(t *testing.T) {
				t.Parallel()
				output := requireCard(t, s.login(t, "root").client, request{pty: pty, command: tc.command})
				if strings.Contains(output, tc.evidence) {
					t.Fatalf("output of %q reached the client:\n%s", tc.command, output)
				}
			})
		}
	}
}

func TestRequestedCommandHasNoSideEffects(t *testing.T) {
	t.Parallel()
	s := start(t, nil)
	target := filepath.Join(t.TempDir(), "created-by-client")
	requireCard(t, s.login(t, "root").client, request{command: "touch " + target})
	if _, err := os.Stat(target); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("stat %s: got %v, want it not to exist", target, err)
	}
}

func TestMissingHostKeyIsCreatedAsEd25519AndUsed(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	path := filepath.Join(dir, "host_key")
	s := startServer(t, dir, env{"HOST_KEY_PATH": path})

	presented := s.login(t, "visitor").hostKey
	if presented.Type() != ssh.KeyAlgoED25519 {
		t.Fatalf("host key type %q, want %q", presented.Type(), ssh.KeyAlgoED25519)
	}
	contents, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("key was not created at HOST_KEY_PATH: %v", err)
	}
	stored, err := ssh.ParsePrivateKey(contents)
	if err != nil {
		t.Fatalf("created key does not parse: %v", err)
	}
	if !bytes.Equal(presented.Marshal(), stored.PublicKey().Marshal()) {
		t.Fatal("server presents a different key from the one it stored")
	}
}

func TestHostKeySurvivesARestart(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	vars := env{"HOST_KEY_PATH": filepath.Join(dir, "host_key")}

	first := startServer(t, dir, vars)
	before := first.login(t, "visitor").hostKey
	first.kill()
	after := startServer(t, dir, vars).login(t, "visitor").hostKey

	if !bytes.Equal(before.Marshal(), after.Marshal()) {
		t.Fatalf("host key changed from %s to %s", ssh.FingerprintSHA256(before), ssh.FingerprintSHA256(after))
	}
}

func TestExistingReadOnlyHostKeyIsUsed(t *testing.T) {
	t.Parallel()
	_, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(private)
	if err != nil {
		t.Fatal(err)
	}
	block, err := ssh.MarshalPrivateKey(private, "")
	if err != nil {
		t.Fatal(err)
	}
	contents := pem.EncodeToMemory(block)
	dir := t.TempDir()
	path := filepath.Join(dir, "host_key")
	if err := os.WriteFile(path, contents, 0o400); err != nil {
		t.Fatal(err)
	}

	l := startServer(t, dir, env{"HOST_KEY_PATH": path}).login(t, "visitor")
	requireCard(t, l.client, request{})
	if !bytes.Equal(l.hostKey.Marshal(), signer.PublicKey().Marshal()) {
		t.Fatal("server does not present the key it was given")
	}
	after, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(after, contents) {
		t.Fatal("server rewrote the existing key file")
	}
}

func TestHostKeyPathDefaultsToDotSSH(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	s := startServer(t, dir, nil)
	requireCard(t, s.login(t, "visitor").client, request{})
	if _, err := os.Stat(filepath.Join(dir, ".ssh", "host_key")); err != nil {
		t.Fatal(err)
	}
}

func TestServerListensOnlyOnHOST(t *testing.T) {
	t.Parallel()
	addresses, err := net.InterfaceAddrs()
	if err != nil {
		t.Fatal(err)
	}
	var external net.IP
	for _, address := range addresses {
		if network, ok := address.(*net.IPNet); ok && network.IP.To4() != nil && network.IP.IsGlobalUnicast() {
			external = network.IP
			break
		}
	}
	if external == nil {
		t.Skip("no non-loopback IPv4 address on this machine")
	}

	s := start(t, env{"HOST": "127.0.0.1"})
	conn, err := net.DialTimeout("tcp", net.JoinHostPort(external.String(), s.port), 2*time.Second)
	if err == nil {
		conn.Close()
		t.Fatalf("bound to 127.0.0.1 but reachable at %s", external)
	}
}

func TestSilentClientIsDisconnectedAfterIdleTimeout(t *testing.T) {
	t.Parallel()
	const idle = time.Second
	s := start(t, env{"IDLE_TIMEOUT": idle.String(), "MAX_TIMEOUT": "1m"})

	began := time.Now()
	if err := waitClosed(s.dialTCP(t), patience); err != nil {
		t.Fatal(err)
	}
	requireAtLeast(t, time.Since(began), idle)
}

func TestClientThatGoesQuietAfterLoginIsDisconnected(t *testing.T) {
	t.Parallel()
	const idle = time.Second
	s := start(t, env{"IDLE_TIMEOUT": idle.String(), "MAX_TIMEOUT": "1m"})

	began := time.Now()
	client := s.login(t, "visitor").client
	closed := make(chan struct{})
	go func() {
		defer close(closed)
		_ = client.Wait() // any reason for the disconnect counts
	}()
	select {
	case <-closed:
	case <-time.After(patience):
		t.Fatalf("still connected after %v", patience)
	}
	requireAtLeast(t, time.Since(began), idle)
}

func TestActiveClientOutlivesIdleTimeout(t *testing.T) {
	t.Parallel()
	s := start(t, env{"IDLE_TIMEOUT": "1s", "MAX_TIMEOUT": "1m"})

	select {
	case <-keepBusy(s.login(t, "visitor").client):
		t.Fatal("disconnected although it was sending traffic every 100ms")
	case <-time.After(2500 * time.Millisecond):
	}
}

func TestBusyClientIsDisconnectedAtMaxTimeout(t *testing.T) {
	t.Parallel()
	const maximum = 2 * time.Second
	s := start(t, env{"IDLE_TIMEOUT": "1s", "MAX_TIMEOUT": maximum.String()})

	began := time.Now()
	select {
	case <-keepBusy(s.login(t, "visitor").client):
	case <-time.After(patience):
		t.Fatalf("still connected after %v", patience)
	}
	requireAtLeast(t, time.Since(began), maximum)
}

func TestClientTricklingItsBannerIsDisconnectedAtMaxTimeout(t *testing.T) {
	t.Parallel()
	s := start(t, env{"IDLE_TIMEOUT": "1s", "MAX_TIMEOUT": "2s"})
	conn := s.dialTCP(t)
	go func() {
		// One byte per 100ms stays under the 255-byte limit on an SSH
		// identification line for the whole test.
		for _, b := range []byte("SSH-2.0-" + strings.Repeat("a", 200)) {
			if _, err := conn.Write([]byte{b}); err != nil {
				return
			}
			time.Sleep(100 * time.Millisecond)
		}
	}()
	if err := waitClosed(conn, patience); err != nil {
		t.Fatal(err)
	}
}

func TestMaxTimeoutAppliesWhenShorterThanIdleTimeout(t *testing.T) {
	t.Parallel()
	s := start(t, env{"IDLE_TIMEOUT": "1m", "MAX_TIMEOUT": "1s"})
	if err := waitClosed(s.dialTCP(t), patience); err != nil {
		t.Fatal(err)
	}
}

func TestClientOverTheConnectionLimitWaitsForASlot(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name  string
		limit int
		vars  env
	}{
		{"MAX_CONNECTIONS=1", 1, env{"MAX_CONNECTIONS": "1"}},
		{"MAX_CONNECTIONS=3", 3, env{"MAX_CONNECTIONS": "3"}},
		{"default of 64", 64, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			s := start(t, tc.vars)
			held := make([]net.Conn, tc.limit)
			for i := range held {
				held[i] = s.hold(t)
			}
			waiting := s.dialTCP(t)
			requireQueued(t, waiting)

			held[0].Close()
			l, err := handshake(waiting, "visitor")
			if err != nil {
				t.Fatalf("waiting client was not served once a slot freed up: %v", err)
			}
			requireCard(t, l.client, request{})
		})
	}
}

func TestOneFreedSlotServesOneWaitingClient(t *testing.T) {
	t.Parallel()
	s := start(t, env{"MAX_CONNECTIONS": "2"})
	first := s.hold(t)
	s.hold(t)

	first.Close()
	s.hold(t)
	requireQueued(t, s.dialTCP(t))
}

func TestIdleTimeoutFreesASlotForAWaitingClient(t *testing.T) {
	t.Parallel()
	s := start(t, env{"MAX_CONNECTIONS": "1", "IDLE_TIMEOUT": "2s"})
	s.hold(t)
	if err := fetchCard(s.addr, "visitor"); err != nil {
		t.Fatalf("waiting client was not served after the silent one timed out: %v", err)
	}
}

func TestMoreVisitorsThanSlotsAreAllServed(t *testing.T) {
	t.Parallel()
	s := start(t, env{"MAX_CONNECTIONS": "2"})
	const visitors = 12
	results := make(chan error, visitors)
	for i := range visitors {
		go func() { results <- fetchCard(s.addr, "visitor"+strconv.Itoa(i)) }()
	}
	for range visitors {
		if err := <-results; err != nil {
			t.Error(err)
		}
	}
}

func TestInvalidLimitsStopTheProgramAtStartup(t *testing.T) {
	t.Parallel()
	for variable, values := range map[string][]string{
		"IDLE_TIMEOUT":    {"soon", "30", "0", "0s", "-5s"},
		"MAX_TIMEOUT":     {"soon", "120", "0", "0s", "-2m"},
		"MAX_CONNECTIONS": {"many", "0", "-1", "1.5", "10s"},
	} {
		for _, value := range values {
			t.Run(variable+"="+value, func(t *testing.T) {
				t.Parallel()
				dir := t.TempDir()
				s := launch(t, dir, env{
					"HOST_KEY_PATH": filepath.Join(dir, "host_key"),
					variable:        value,
				})
				select {
				case <-s.exited:
				case <-time.After(patience):
					t.Fatalf("still running after %v", patience)
				}
				if code := s.cmd.ProcessState.ExitCode(); code <= 0 {
					t.Errorf("got %v, want a non-zero exit status", s.cmd.ProcessState)
				}
				if !strings.Contains(s.log.String(), variable) {
					t.Errorf("message does not name %s:\n%s", variable, s.log)
				}
			})
		}
	}
}

func TestSIGTERMStopsAnUnusedServerCleanly(t *testing.T) {
	t.Parallel()
	start(t, nil).terminate(t)
}

func TestSIGTERMStopsTheServerWhileAClientIsConnected(t *testing.T) {
	t.Parallel()
	s := start(t, nil)
	s.login(t, "visitor")
	s.terminate(t)
}

func TestSIGTERMStopsTheServerWhileClientsAreWaiting(t *testing.T) {
	t.Parallel()
	s := start(t, env{"MAX_CONNECTIONS": "1"})
	s.hold(t)
	requireQueued(t, s.dialTCP(t))
	s.terminate(t)
}

func TestPreviewPrintsTheCardWithoutListening(t *testing.T) {
	t.Parallel()
	// The port is taken, so a preview that tried to listen could not succeed.
	taken, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer taken.Close()
	_, port, err := net.SplitHostPort(taken.Addr().String())
	if err != nil {
		t.Fatal(err)
	}

	dir := t.TempDir()
	cmd := command(dir, env{
		"PREVIEW":       "1",
		"HOST":          "127.0.0.1",
		"PORT":          port,
		"HOST_KEY_PATH": filepath.Join(dir, "host_key"),
	})
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), patience)
	defer cancel()
	stop := context.AfterFunc(ctx, func() { _ = cmd.Process.Kill() })
	defer stop()

	if err := cmd.Wait(); err != nil {
		t.Fatalf("got %v, want exit status 0; stderr:\n%s", err, &stderr)
	}
	if !strings.Contains(stdout.String(), cardMarker) {
		t.Fatalf("stdout does not contain %q:\n%q", cardMarker, stdout.String())
	}
}

func TestLocalPortForwardingIsRefused(t *testing.T) {
	t.Parallel()
	target, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer target.Close()
	reached := make(chan struct{})
	go func() {
		if conn, err := target.Accept(); err == nil {
			conn.Close()
			close(reached)
		}
	}()

	client := start(t, nil).login(t, "visitor").client
	forwarded, err := client.Dial("tcp", target.Addr().String())
	if err == nil {
		forwarded.Close()
		t.Fatal("direct-tcpip channel was opened")
	}
	var refusal *ssh.OpenChannelError
	if !errors.As(err, &refusal) {
		t.Fatalf("got %v, want the channel to be refused", err)
	}
	select {
	case <-reached:
		t.Fatal("server connected to the forwarding target")
	case <-time.After(200 * time.Millisecond):
	}
}

func TestRemotePortForwardingIsRefused(t *testing.T) {
	t.Parallel()
	client := start(t, nil).login(t, "visitor").client
	payload := ssh.Marshal(struct {
		Address string
		Port    uint32
	}{"127.0.0.1", 0})
	accepted, _, err := client.SendRequest("tcpip-forward", true, payload)
	if err != nil {
		t.Fatal(err)
	}
	if accepted {
		t.Fatal("tcpip-forward was accepted")
	}
}
