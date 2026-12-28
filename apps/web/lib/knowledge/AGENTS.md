# Knowledge index

Notes, voice-note transcripts and uploaded PDFs, chunked and embedded.

- **A new write path for a note's title or content, a transcript or a document
  must call `enqueueKnowledgeReindex`, and a delete `deleteKnowledgeSource`**, or
  the source silently drops out of search.
- Chunks carry `sourceKey` (`note:`, `document:`, `voice-note:`) and never a
  notebook id. A notebook is a filter, not an index.
- The chunker is `@repo/utils/knowledge-chunk`. Changing boundaries or the header
  means bumping `CHUNKER_VERSION` and running
  `bun run knowledge:reindex --execute --force`; nothing sweeps on its own.
- `$text` indexes `body`, while embeddings use `text`, which adds the title and
  heading path.
- Jobs share the agent-memory queue and drain in `after()` or on the
  `/api/jobs/agent-memory` tick. The tick also runs `reconcileKnowledgeIndex`,
  which requeues sources without chunks and recreates a missing vector index.
- Chunk ids are stable per `(sourceKey, ordinal)` and vectors are reused by
  content hash, so an edit embeds only what changed.
- Retrieval fuses vector and text results and falls back to text alone when the
  vector index errors. A wrong or missing index shows as worse results, not an
  error. `bun run knowledge:indexes --execute` creates it.
- `getKnowledgeSpace` never loads vectors on a GET: it returns the last projection
  marked `stale` while a job recomputes.
