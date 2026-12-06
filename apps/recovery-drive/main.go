package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"syscall"

	"golang.org/x/crypto/ssh"

	"github.com/denizlg24/recovery-drive/internal/app"
	"github.com/denizlg24/recovery-drive/internal/drive"
	"github.com/denizlg24/recovery-drive/internal/platform"
	"github.com/denizlg24/recovery-drive/internal/sshsig"
	"github.com/denizlg24/recovery-drive/internal/tray"
	"github.com/denizlg24/recovery-drive/internal/trust"
)

var version = "dev"

const maxLogBytes = 5 << 20

// The macOS tray must run on the main thread.
func init() { runtime.LockOSThread() }

func main() {
	if len(os.Args) > 1 && os.Args[1] == "check" {
		os.Exit(check(os.Args[2:]))
	}

	fs := flag.NewFlagSet("recovery-drive", flag.ExitOnError)
	headless := fs.Bool("headless", false, "run without the tray icon")
	devListen := fs.String("dev-listen", "", "serve on this local address instead of the tailnet (testing only)")
	trustForge := fs.String("trust-forge", "", "file of keys that sign drive markers, replacing the built-in Forge key (testing only)")
	trustOwner := fs.String("trust-owner", "", "file of keys that sign maintenance grants, replacing the built-in owner key (testing only)")
	verboseTailnet := fs.Bool("verbose-tailnet", false, "log tailnet internals")
	noAutostart := fs.Bool("no-autostart", false, "do not register the app to start at login")
	showVersion := fs.Bool("version", false, "print the version")
	_ = fs.Parse(os.Args[1:])

	if *showVersion {
		fmt.Println(version)
		return
	}

	setupLogging(*headless)
	// Tailscale uploads its own logs to log.tailscale.com unless told not to.
	_ = os.Setenv("TS_NO_LOGS_NO_SUPPORT", "true")

	forge, err := loadKeys(*trustForge, trust.ForgeDR)
	if err != nil {
		log.Fatalf("trusted marker keys: %v", err)
	}
	owner, err := loadKeys(*trustOwner, trust.Owner)
	if err != nil {
		log.Fatalf("owner keys: %v", err)
	}
	dev := *devListen != "" || *trustForge != "" || *trustOwner != ""
	release, err := platform.SingleInstance()
	if err != nil {
		log.Fatal(err)
	}
	defer release()
	if !dev && !*headless && !*noAutostart {
		if exe, err := os.Executable(); err == nil {
			if changed, err := platform.EnsureAutostart(exe); err != nil {
				log.Printf("autostart: %v", err)
			} else if changed {
				log.Printf("registered to start at login: %s", exe)
			}
		}
	}
	log.Printf("recovery-drive %s starting (%s/%s)", version, runtime.GOOS, runtime.GOARCH)
	if len(owner) == 0 {
		log.Print("no owner key: maintenance grants will be refused")
	}

	a := app.New(app.Options{
		Version:        version,
		TrustedForge:   forge,
		Owner:          owner,
		DevListen:      *devListen,
		VerboseTailnet: *verboseTailnet,
	})
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if *headless {
		a.Run(ctx)
		return
	}
	done := make(chan struct{})
	go func() {
		a.Run(ctx)
		close(done)
	}()
	go func() {
		<-ctx.Done()
		tray.Quit()
	}()
	tray.Run(a, tray.Options{ShowQuit: dev, OnQuit: stop})
	stop()
	<-done
}

func loadKeys(override string, builtin func() ([]ssh.PublicKey, error)) ([]ssh.PublicKey, error) {
	if override != "" {
		return sshsig.ReadKeys(override)
	}
	return builtin()
}

func setupLogging(headless bool) {
	dir := platform.LogDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return
	}
	path := filepath.Join(dir, "recovery-drive.log")
	if info, err := os.Stat(path); err == nil && info.Size() > maxLogBytes {
		_ = os.Rename(path, path+".1")
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return
	}
	var out io.Writer = f
	if headless {
		out = io.MultiWriter(os.Stderr, f)
	}
	log.SetOutput(out)
	log.SetFlags(log.LstdFlags | log.LUTC)
}

// check verifies the marker on a volume and prints the drive's identity, for
// enrolment and for debugging a drive the tray rejects.
func check(args []string) int {
	fs := flag.NewFlagSet("check", flag.ExitOnError)
	trustForge := fs.String("trust-forge", "", "file of keys that sign drive markers")
	_ = fs.Parse(args)
	if fs.NArg() != 1 {
		fmt.Fprintln(os.Stderr, "usage: recovery-drive check [--trust-forge FILE] <volume>")
		return 2
	}
	keys, err := loadKeys(*trustForge, trust.ForgeDR)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	d, err := drive.Open(fs.Arg(0), keys)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	out := map[string]any{"root": d.Root, "identity": d.Identity}
	if cfg, err := d.LoadConfig(); err != nil {
		out["configError"] = err.Error()
	} else {
		out["hostname"] = cfg.Tailnet.Hostname
		out["port"] = cfg.Port
		out["hasAuthKey"] = cfg.Tailnet.AuthKey != ""
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	_ = enc.Encode(out)
	return 0
}
