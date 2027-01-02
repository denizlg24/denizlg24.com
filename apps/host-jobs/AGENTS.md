# apps/host-jobs: the queue for long jobs

A compiled Bun daemon on Forge (`host-jobs.service`) that runs commands lasting
minutes to days: proofs, model runs, builds. Its wire contract is
`packages/schemas/src/cloud/host-jobs.ts`. The cloud API relays it at
`/api/host-jobs`; the pages are `apps/forge/app/(app)/jobs`. Setting it up and the
Mac command: `infra/host-jobs/README.md`.

- **A command is code that nobody checked**, and MCP clients queue them. What a job may
  do is fixed in `infra/host-jobs/host-job@.service`, which root owns. The daemon only
  starts instances of it, and polkit lets it manage no other unit. Never switch to
  transient units: whoever may start one chooses its user and sandbox, which is root.
- **The daemon and its jobs are two users.** As one, a job could read the daemon's token
  from `/proc` and manage units through it.
- **A job reaches the Internet and nothing that trusts Forge's address**: not loopback,
  the LAN or the tailnet. All IPv6 is denied, since the LAN has public addresses there.
  So two processes of one job cannot talk over TCP on localhost; use a unix socket.
  Never allow a loopback address for one service: systemd allows it on every port, and
  what listens on 0.0.0.0 answers there.
- **Nothing may run as the jobs' user outside a sandbox**, not even to copy files: jobs see
  through `/proc/<pid>/root` of every process of their user. `receive` is for that.
- **Root opens no path in a job's folder.** The daemon owns those folders and could put a
  link there, so the log is opened by the job's own script.
- **What a job can write is hostile to the daemon too**: `out/ended` may be a pipe or
  endless, and a log may hold numbers that make no date.
- **OrbStack and containers ignore the unit's file and network isolation** without a
  word. Check changes to the sandbox on a real kernel.
- **Read workspace files only through `files.ts`.** Jobs write there, and a symlink or a
  directory swapped during the read must not show the host's files.
- **Pausing is SIGSTOP, not `systemctl freeze`**: systemd does not tell polkit which
  unit a freeze is for, so that permission could not be limited to jobs.
- **Jobs outlive the daemon.** `ExecStopPost` writes how a unit ended to `out/ended`, and
  the next daemon reads it. Never stop jobs on shutdown.
- **`resume` means after a reboot only**, which the boot id decides. A job that fails by
  itself is never run again.
- The queue is strictly in order. Letting small jobs pass would starve a large one.
- `HOST_JOBS_CPUS` and `HOST_JOBS_MEMORY_GB` share out what `hostjobs.slice` allows:
  change them together.
- It answers with bare JSON and `{error: {code, message}}`. Long polls stay under
  Cloudflare's 100 s.
- **A new field of `JobRecord` needs a default once this has been released.** A record
  that does not parse stays on disk but leaves the queue, and its job runs on unseen.
