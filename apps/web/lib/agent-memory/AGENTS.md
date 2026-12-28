# Agent memory

Memories form from what the owner does or says. Do not ingest a domain in bulk
when it is already searchable.

## Conflicts

- The formation model only reports that two statements disagree;
  `classifyTemporalConflict` (`temporal-succession.ts`) decides. A later statement
  supersedes, the same instant contradicts, an older state is dropped as stale.
- Undated statements need `SUCCESSION_MIN_SEPARATION_MS` between them to count as
  succession, which is why formation pushes for `temporal.validFrom`.
- A less explicit statement never supersedes a more explicit one, however late.
- `INFORMATIONAL_REVIEW_FLAGS` do not hold auto-promotion; every other flag does.
  Decide which a new flag is.

## Saving

- `save_memory` goes through the candidate path, which queues the embedding. It must
  not queue formation on its evidence, or extraction re-derives the memory as a
  competing candidate.
- Dedup happens on save: a restatement reinforces, a changed value supersedes.
- **An incognito turn writes nothing.** Tools learn the mode from
  `ToolExecutionContext.memoryMode`; a memory-writing tool that ignores it writes
  anyway.
- Jev's second opinion may only hold a candidate back: confidence takes the lower
  value, explicitness only falls, sensitivity only rises. Letting it raise
  confidence would wave candidates into auto-promotion.

## Job queue

- `jobs.ts` is shared with agent tasks, background runs and knowledge indexing.
  Anything that can outlive the six-minute lease runs inside
  `withMemoryJobHeartbeat`.
- `/api/jobs/agent-memory` drains it and also fires tasks and schedule triggers.
- Keep the Mongo `user` collection: its one document is the owner's identity here.
