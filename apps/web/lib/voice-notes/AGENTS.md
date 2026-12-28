# Voice notes

- Long audio fails at the provider: `gpt-transcribe` answers a long request with a
  500 whatever its size. Notes are cut into `AUDIO_PIECE_SECONDS` pieces with the
  image's static ffmpeg (`FFMPEG_PATH`) and transcribed in order, each prompted
  with the previous tail. Pieces are saved as they finish, so a retry resumes.
- Dictation (`/voice-notes/transcribe`) is a single request and keeps that limit.
- The desktop web view ignores `audioBitsPerSecond` and records at about twice the
  bitrate asked for. Size limits must allow for it.
- `context` is derived once, at save. `contextSource: "manual"`, set or cleared, is
  never derived again, and an upload without `recordedAt` is never linked.
- Groups are not stored on a voice note; they are read through its linked notes.
- A changed transcript must be queued for reindexing (`../knowledge/AGENTS.md`).
- Recordings are the reason for `proxyClientMaxBodySize` in `next.config.ts`; raise
  it with `VOICE_NOTE_MAX_BYTES`.
