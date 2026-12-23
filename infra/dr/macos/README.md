# Mac backup copies

A menu bar app and `dr-backups` command that pull the hosts' signed restic
repositories over SSH and mirror them into iCloud Drive with `dr-sync`.

```sh
infra/dr/macos/install --config /absolute/private/config.env
dr-backups status
```

The installer explicitly enables a long-running menu bar process, including
when an earlier installation was disabled. It appears as an iCloud-drive icon,
starts in the logged-in Aqua session, and schedules a copy at login and hourly
while the Mac is awake. Configuration and signing keys stay outside the
repository. The process uses its installed files and Homebrew PATH, so the
checkout need not stay open.

The installer requires an Apple Development or Developer ID Application signing
identity in the login keychain. Set `DR_MACOS_SIGNING_IDENTITY` to select one
explicitly. It installs `~/Applications/DR Backups.app` with a stable signed
identity, so Homebrew Python updates no longer change the application responsible
for iCloud access. Allow this app to access iCloud Drive when macOS asks; the
copy helpers inherit that permission. The installer rejects ad-hoc signing.

```sh
dr-backups run      # copy now
dr-backups status
dr-backups menu     # reopen the menu app after Quit
dr-backups logs     # open the log directory
```

The config needs the SSH endpoints, `DR_ICLOUD_ROOT`, the allowed signers, the
restic password files, the Mac completion key and the iCloud heartbeat URLs.

The status-page reporting wrapper is installed separately, with
`STATUS_AGENT_MAC_TOKEN` loaded into the installer's environment:

```sh
python3 infra/status/install-macos.py --dr-config /absolute/private/config.env
```

It reports the menu process state every minute and can ask the running app to
copy now or change its automatic interval.

Re-running the installer restarts an idle menu process. If a legacy copy or a
menu-started task is active, installation stops before changing files; run it
again after that task finishes.

`recover --source icloud` restores from this copy.
