# Study space

Chunks and retrieval: `../knowledge/AGENTS.md`. Study chat tools live in
`../agent/study-*.ts`.

- `resolveNotebookSourceKeys` scopes everything; a course notebook reads
  `Course.noteIds` live.
- Cards and questions are stale on read, not by flag: a source chunk that is
  missing or whose `contentHash` changed marks them stale.
- **Study chat is always incognito and has no connectors.** The route sets both
  before the turn. `notebookId` comes from the route, never the model, and
  `sourceChunkIds` the model names are kept only if the conversation retrieved
  them or they belong to the notebook.
- FSRS runs without fuzz (`@repo/utils/study`), so the interval a review button
  shows is the one booked.
