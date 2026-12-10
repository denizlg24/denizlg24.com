// Package tray is the only thing a family member ever sees: an icon with
// three states and two actions.
package tray

import (
	"encoding/json"
	"fmt"
	"log"
	"strings"
	"time"

	"fyne.io/systray"

	"github.com/denizlg24/recovery-drive/internal/app"
	"github.com/denizlg24/recovery-drive/internal/platform"
)

type Options struct {
	ShowQuit bool
	OnQuit   func()
}

// Run blocks on the main thread until the tray exits.
func Run(a *app.App, opts Options) {
	systray.Run(func() { onReady(a, opts) }, func() {
		if opts.OnQuit != nil {
			opts.OnQuit()
		}
	})
}

func onReady(a *app.App, opts Options) {
	icons := buildIcons()
	setIcon(icons.idle)
	systray.SetTooltip("Recovery Drive")

	status := systray.AddMenuItem("Starting…", "")
	status.Disable()
	detail := systray.AddMenuItem("", "")
	detail.Disable()
	detail.Hide()
	systray.AddSeparator()
	eject := systray.AddMenuItem("Eject safely", "Stop using the drive so it can be unplugged")
	eject.Disable()
	diagnostics := systray.AddMenuItem("Copy diagnostics", "Copy details to send to Deniz")
	var quit *systray.MenuItem
	if opts.ShowQuit {
		systray.AddSeparator()
		quit = systray.AddMenuItem("Quit", "")
	}

	render := func(s app.Snapshot) {
		title, sub := describe(s)
		status.SetTitle(title)
		if sub == "" {
			detail.Hide()
		} else {
			detail.SetTitle(sub)
			detail.Show()
		}
		systray.SetTooltip("Recovery Drive — " + title)
		switch s.Phase {
		case app.PhaseConnected:
			setIcon(icons.ok)
		case app.PhaseProblem, app.PhaseNotOurs:
			setIcon(icons.problem)
		default:
			setIcon(icons.idle)
		}
		if s.Session {
			eject.Enable()
		} else {
			eject.Disable()
		}
	}
	render(a.Snapshot())
	a.OnChange(render)

	go func() {
		for {
			var quitC <-chan struct{}
			if quit != nil {
				quitC = quit.ClickedCh
			}
			select {
			case <-eject.ClickedCh:
				status.SetTitle("Ejecting…")
				if err := a.Eject(); err != nil {
					log.Printf("eject: %v", err)
					status.SetTitle("Could not eject — close any windows using the drive and try again")
				} else {
					status.SetTitle("Safe to unplug the drive")
				}
			case <-diagnostics.ClickedCh:
				body, _ := json.MarshalIndent(a.Diagnostics(), "", "  ")
				if err := platform.CopyToClipboard(string(body)); err != nil {
					log.Printf("clipboard: %v", err)
				}
			case <-quitC:
				systray.Quit()
				return
			}
		}
	}()
}

// describe turns the state into plain language for whoever owns the computer.
func describe(s app.Snapshot) (string, string) {
	switch s.Phase {
	case app.PhaseConnected:
		last := latest(s)
		if last.IsZero() {
			return "Connected — waiting for the first backup", ""
		}
		return "Connected — last backup " + humanize(last), ""
	case app.PhaseConnecting:
		return "Connecting…", ""
	case app.PhaseNotOurs:
		return "Not a recovery drive", "The plugged-in drive is not the one Deniz set up"
	case app.PhaseProblem:
		return "Problem (open for details)", capitalize(s.Problem)
	default:
		return "Drive not plugged in", ""
	}
}

func latest(s app.Snapshot) time.Time {
	var t time.Time
	if s.Server == nil {
		return t
	}
	for _, v := range s.Server.LastSnapshot {
		if v.After(t) {
			t = v
		}
	}
	return t
}

func humanize(t time.Time) string {
	now := time.Now()
	d := now.Sub(t)
	local := t.Local()
	switch {
	case d < 2*time.Minute:
		return "just now"
	case d < time.Hour:
		return fmt.Sprintf("%d minutes ago", int(d.Minutes()))
	case sameDay(local, now):
		return "today at " + local.Format("15:04")
	case sameDay(local, now.AddDate(0, 0, -1)):
		return "yesterday at " + local.Format("15:04")
	default:
		return local.Format("2 Jan at 15:04")
	}
}

func sameDay(a, b time.Time) bool {
	ay, am, ad := a.Date()
	by, bm, bd := b.Date()
	return ay == by && am == bm && ad == bd
}

func capitalize(s string) string {
	if s == "" {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:]
}

func Quit() { systray.Quit() }
