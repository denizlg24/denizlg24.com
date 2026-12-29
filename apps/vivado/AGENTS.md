# apps/vivado: the FPGA workstation

A compiled Bun daemon on Forge (`vivado-agent.service`) that owns Vivado's projects,
job queue and consoles. Its wire contract is `packages/schemas/src/cloud/vivado.ts`.
The cloud API (`/api/vivado`) and web (`/api/admin/vivado`) relay to it unchanged; the
UI is `packages/vivado-ui`. The licence, installer and Mac command are
`infra/vivado/README.md`.

- **A project is code from the Internet.** HDL, Tcl and git config all run programs, so
  nothing from one runs on the host: git runs in the shell container, Vivado in a
  job's. Read files under a project or job only through `resolveInside`, which refuses
  a symlink out.
- **Internet or licence, never both.** `vivado-shell` has egress and no tools or
  licence. Jobs and `vivado-tcl` share the namespace of `vivado-station`, which has the
  licensed address and no route out. **The two sides share no directory**: a unix
  socket or a git hook left in one would join them, even through a read-only mount.
  The shell gets results as archives over its socket (`vivado fetch`), and a Tcl
  console works on a copy that is deleted when it closes.
- **The shell reaches the Internet and nothing private** (`egress.ts`). The LAN and
  tailnet trust Forge's address. It does not start until the rules read back.
- **Snapshots are copied in a container.** The shell can swap a project for a symlink
  between a check and a copy on the host.
- **Jobs outlive the daemon.** Their containers are detached and write their own log.
  `Queue.follow` picks a running one up after a restart, so never stop containers on
  shutdown. Consoles likewise: tmux in the container holds the session.
- **`state.json` is shared with `infra/vivado/vivado-forge`**, which creates jobs from
  the Mac and reads their state. Its first fields and Unix-second times are that
  contract, as are the `log`, `work/` and `cancel` names.
- **A job runs on a snapshot** taken when it is submitted, at `/work`. Metadata about a
  project lives in `meta/`, outside the directory its own code can write.
- **`/opt/vivado/.ready` names the release in use.** `infra/vivado/install` removes it
  while it works, which is what holds the queue, and keeps the old name in `.held`.
- **Quote with `tclWord` and `shellWord`.** File names go into generated scripts.
- **Reports are recognised by their banner**, not their name, so a user's own script
  gets the same metrics. A routed report beats a synthesized one.
- xsim exits 0 after `$fatal`; the log decides. `.v` files are read as plain Verilog.
- It runs outside `vivado.slice`: a job at that slice's memory limit must not take the
  queue down.
- It answers with bare JSON and `{error: {code, message}}`. Long polls stay under
  Cloudflare's 100 s.
