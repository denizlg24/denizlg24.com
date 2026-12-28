# Sprints

The runner is `apps/agent-runner`; its `AGENTS.md` covers slots, credentials and the
incident-fix boundary.

- **The runner always pulls; web never calls it.** It posts terminal output and
  long-polls for input.
- Output appends under a compare-and-set on `CodingRun.terminalEnd`, so a runner
  replaying from offset 0 adds only what is new. Web keeps a bounded tail.
- Owner input is at-most-once: the runner's pull deletes what it returns.
- Long polls read Mongo as well as the in-process wake-up, so they work across
  replicas. Keep both.
- A sprint with `incident` set cannot be edited, extended or merged. Its id is hashed
  from the incident, which is the dedupe.
