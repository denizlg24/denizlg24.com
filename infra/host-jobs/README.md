# The queue for long jobs

`apps/host-jobs` runs commands on Forge that last minutes to days, at the lowest
priority. Jobs are queued from https://forge.denizlg24.com/jobs, from an MCP client
(`forge_jobs_run`), or with `forge-job` from a project's folder on the Mac.

| File | On Forge |
| --- | --- |
| `host-job@.service`, `host-job` | One job: its user, sandbox and how its end is recorded |
| `resolv.conf` | The jobs' resolvers, since they cannot reach the host's |
| `receive` | Takes the files of `forge-job` in, inside a sandbox |
| `hostjobs.slice` | What all jobs together may use |
| `host-jobs.rules` | Lets the daemon manage the units of its jobs, and no other |
| `host-jobs.sysusers.conf` | The daemon's user and the jobs' user |
| `forge-job` | The Mac command; not installed on Forge |

Everything lives in `/mnt/build/host-jobs`: `workspaces/`, `jobs/` (state and logs) and
`home/`, the jobs' home directory. Tools that jobs install there, such as `uv` or
`rustup`, stay for the next ones. None of it is backed up.

## First installation

`release-host-jobs.yml` installs the files but starts nothing until the settings exist.
It needs the `forge-agent-install` of this release, which `release-deploy-agent.yml`
ships.

1. Write `/etc/forge/host-jobs.env` (root, 0600) after
   `infra/systemd/host-jobs.env.example`, with a token from `openssl rand -hex 32`.
2. `sudo systemctl enable --now host-jobs`
3. Give the cloud API the same token and the daemon's URL as `HOST_JOBS_TOKEN` and
   `HOST_JOBS_URL`, and restart it.

## From the Mac

    ln -s "$PWD/infra/host-jobs/forge-job" ~/.local/bin/forge-job
    cd some/project
    forge-job -c 3 -m 16 -r -p 'layer {done}' -T 32 -d ./run.sh 8192

It copies the folder to the workspace of the same name. With a `.forgeignore` it also
deletes there what is gone here, except what that file lists: list what jobs write.
Needs `jq`.
