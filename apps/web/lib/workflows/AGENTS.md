# Domain events and triggers

- **Emit from services, and never let emitting fail the caller.**
  `emitDomainEvent` swallows its own errors. Pass a `dedupeKey` when a retried
  job could emit twice.
- **Loop protection depends on causation.** Every event carries the trigger chain
  that caused it: `withCausation` in-process, and `workflow_causations` looked up
  from `x-agent-actor` when the work comes back through MCP. A trigger never fires
  on a chain that contains it, nor past `TRIGGER_DEPTH_MAX`. New ways of doing
  work from a trigger must carry the chain.
- The header can be claimed by any service token, so it may only ever suppress.
- `maxPerHour` is claimed atomically; excess events are skipped, not queued.
- An agent trigger succeeds when its run is queued. The run's own failure does
  not count towards `TRIGGER_FAILURES_TO_DISABLE`.
- Work a trigger caused is not memory evidence (`isWorkflowCaused`): it is not
  something the owner did.
- A trigger has no page, so its schema refuses `$this` and `insert-template`.
- Schedule triggers ride `/api/jobs/agent-memory` (`fireScheduledTriggers`).
