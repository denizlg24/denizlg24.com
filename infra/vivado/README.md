# Vivado on Forge

The Mac runs the SSH client and Screen Sharing. Forge runs an interactive
desktop and one batch job at a time. Both use the same Vivado installation,
license directory and isolated network namespace. The installer alone needs
outbound Internet access. There is no public HTTP or VNC listener.

## Daily use

Open Vivado 2026.2 on the Mac to start or reconnect to the desktop. Closing
Screen Sharing leaves Vivado running. Quit Vivado inside the desktop to end
the session. Save GUI projects under `/work`, backed by
`/mnt/build/vivado/desktop` on Forge. The dashboard's projects are not there:
the desktop is licensed, and shares no writable directory with the shell that
has the Internet. Use `/jobs/<id>/work` to inspect a
batch job read-only. Copy files into a GUI project before editing them.
For example, copy a local folder into a fresh remote project with
`rsync -rt ./my-design/ forge:/mnt/build/vivado/desktop/my-design/`.

The command line sends project-relative files from the current directory.
Run it inside a project. It includes HDL, constraints, Tcl, memory files,
block designs and IP definitions listed in `vivado`. It skips hidden files,
symlinks, previous results and build caches. Add any additional inputs to
the allowlist before running designs that need them. Absolute Mac paths and
locally attached USB hardware are unavailable on Forge.

```sh
vivado --health
vivado -mode batch -source synth.tcl
id=$(vivado --submit -mode batch -source synth.tcl)
vivado --list
vivado --status "$id"
vivado --logs "$id"
vivado --wait "$id"
vivado --fetch "$id"
vivado --cancel "$id"
```

The foreground command waits and returns reports automatically. Once you
have the ID, disconnecting does not cancel the job. Run `--wait` in the same
project directory to resume and collect results. Fetch replaces files at
matching relative paths. Results include `results/`, reports, checkpoints,
bitstreams, logs and CSVs. The server keeps inputs, logs and outputs under
`/mnt/build/vivado/jobs`. There is no automatic deletion. New submissions
stop when less than 12 GiB is free. Keep source code in version control.

## The queue

`apps/vivado` runs the queue, the projects and the consoles; `apps/vivado/AGENTS.md`
has its rules. The dashboard and the Forge console reach it over HTTP. The Mac
command goes through `vivado-forge` on Forge, which only writes a job directory
for that service to find. Treat HDL projects and Tcl as executable code: they
run without the Internet, and never outside a container.

| Command | Input | Output |
| --- | --- | --- |
| health | none | JSON version, installation marker, license presence, free bytes |
| submit | JSON array of Vivado arguments, newline, gzipped tar of regular files | JSON job |
| list | none | JSON array, newest first |
| status ID | none | JSON job |
| logs ID OFFSET | optional byte offset | remaining bytes |
| artifacts ID | terminal job | gzipped tar of results |
| cancel ID | none | JSON snapshot, poll status until terminal |

Job IDs are 32 lowercase hex digits. Timestamps are Unix seconds. Records
carry `id`, `argv`, `created`, `status`, and when available `started`,
`finished`, `code` and `error`. Jobs move from queued to running, then
succeeded, failed, cancelled or interrupted. During provisioning jobs wait
for the installation marker and license. A job outlives a restart of the
service and is picked up again. After a reboot it is interrupted. Completed
jobs remain available. License presence alone
does not establish validity. The install builds a design to prove it.

## Installing and updating Vivado

`install-vivado.yml` installs a release on Forge. Set it up once:

```sh
gh secret set AMD_EMAIL --env forge
gh secret set AMD_PASSWORD --env forge
```

They belong to the `forge` environment, so only an approved run on main reads
them. The AMD account must sign in without a second factor. A separate account
for this is best.

1. Download the release's Linux web installer in a browser. AMD puts it behind
   its sign-in and export form, which the workflow cannot fill in.
   `scp *_Lin64.bin forge:/mnt/build/vivado-setup/installers/`
2. Quit the Vivado desktop and close Tcl consoles.
3. Run the workflow: `gh workflow run install-vivado.yml -f version=2027.1 -f replace=true -f accept_eula=true`

It signs in, waits for the running job and holds the queue. It then installs,
builds a small design, and only then names the release in `/opt/vivado/.ready`.
The AMD token is deleted at the end. Progress is also in
`journalctl -u vivado-install`.

One release with Artix-7 takes 61 GB. With room for a second, the release in use
stays until the new one has built, and stays after that: delete it by hand. If
the install fails, the queue goes back to the old one. Without the room, `replace`
deletes releases to make it, those not in use first, after every check but before
the download. If the release in use had to go and the install fails, there is no
Vivado until a rerun succeeds.

Run the same version with `replace` to change its devices, and name every family
to keep, not only the new one:
`-f 'devices=Artix-7 FPGAs,Install Devices for Kria SOMs and Starter Kits'`.
With 75 GB free the release in use is set aside as `<version>.previous`, and comes
back if the install fails. If Forge goes down in the middle, the queue stays closed
until `/mnt/build/vivado-setup/install restore` or the next install.

## Provisioning a new host

Use a private Forge operator account with UID 1000 and noninteractive sudo.
The Ubuntu image runs as UID 1000. Keep all vendor files, generated
configuration, tokens and licenses out of git. The Docker host must support
systemd cgroups and isolated bridges.

```sh
# Mac, from infra/vivado
ssh forge 'install -d -m700 ~/vivado-setup/runtime'
scp Dockerfile forge:vivado-setup/runtime/
ssh forge 'sudo install -d -o "$USER" -m700 /mnt/build/vivado /mnt/build/vivado-setup /mnt/build/vivado-setup/installers /opt/vivado && sudo docker build -t local/vivado:2026.2 ~/vivado-setup/runtime'
./deploy
./install-mac
ssh forge 'sudo docker exec vivado-station cat /sys/class/net/eth0/address'
vivado --license ~/Downloads/Xilinx.lic
python3 -B verify/test_queue.py
```

Then run the install above.

Generate the node-locked AMD license for this workstation's address. Preserve
`/etc/vivado/address` on this host. Install the file only on its licensed
workstation. Replace an expired license deliberately on Forge. The Mac's
`VIVADO_HOST` can override the default SSH alias. Tailscale may require
interactive verification when the SSH authorization expires.

Jobs, consoles and the desktop run under `vivado.slice` with a combined four
CPU quota and 12 GiB memory ceiling. `./deploy` updates the Mac command's half
and the desktop. `release-vivado.yml` ships the service, its unit and the
console image in `shell/`, through `forge-agent-install --install-vivado`; its
settings are `/etc/forge/vivado.env` (`infra/systemd/vivado-agent.env.example`).
Check `journalctl -u vivado-agent` for errors. Do not copy the setup directory
into an image or a project upload.
