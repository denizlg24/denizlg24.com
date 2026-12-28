# Storage

Production runs `STORAGE_NAMESPACE_MODE=broker-mounted`: one mergerfs tree over an
SSD and an HDD branch, with ids and checksums in protected xattrs that only
`apps/storage-metadata` (root, over a socket) can write. `legacy-dual-path` is the
default in code and in staging.

## Files

- **Everything must be owned by uid 1000.** A file written as root still reads, but
  deletes, renames and uploads fail with EACCES.
- **Files also arrive over SMB**, without going through the API. Those rows have no
  MIME type and a `pending` checksum. Never key a decision on `mime_type` alone:
  use `mimeTypeForFilename` (`packages/schemas/src/cloud/file-types.ts`), which the
  API and the storage app share. `isActiveContent` must run on the resolved type so
  a derived SVG still downloads.
- **The API publishes new inodes and never rewrites bytes in place**, and refuses to
  replace or delete a file a client holds open for writing (`FILE_IN_USE`).
- **Creating a folder stamps its id at once**, and adoption first claims a fresh row
  at that path (`adoptWithProjectionClaim`). Without both, the watcher mints a
  second id and the client's one answers 404.
- **`STORAGE_MIGRATION_MODE` and `STORAGE_RESTORE_ACTIVE` are read once at start.**
  Restart the API before beginning the work they guard.

## Tiering

- **Two implementations, one correct per mode.** `namespace_tiering` is the broker
  one; `tiering_pass` is the legacy one and is disabled at boot on a broker host.
  Code that names `tiering_pass` literally does nothing in production.
- **It moves data between physical disks every night.** Treat changes to it, or to
  its thresholds, as production changes and rehearse with a dry run (`/disks`, or
  `ops:tiering-dry-run` in `apps/api`). It is seeded disabled so arming it is
  deliberate.
- **Only the high watermark decides whether files move.** Age and size rank them.
  Using them as a filter leaves a full SSD with nothing to move.
- **Nothing moves without a verified checksum.** `namespace_checksum` runs an hour
  earlier and is the only way SMB files get one. `verified` in the report separates
  "nothing needs moving" from "nothing can move yet".
- **`files.tier` is a hint.** The branch holding the path is the truth, so the pass
  asks `tier-locate` and repairs rows before selecting.
- **A pass with failed files still reports `completed`.** Read
  `metadata.tieringReport`.
- **`branch-usage-unavailable`** means the host service lacks
  `STORAGE_SSD_BRANCH_PATH` and `STORAGE_HDD_BRANCH_PATH`, not an empty namespace.
- **The mover swaps under a write lease** (`file-lease.ts`), so a file open anywhere
  is deferred. It must copy client streams (`user.DosStream.*`) too.
- **The legacy pass deletes rows whose blob is gone from both tiers.** Keep its check
  that the tier root is not empty: an unmounted disk looks the same.

## S3

- **A bucket is a directory with a `bucket.json` under `S3_ROOT_PATH`.** A project
  credential reaches one bucket named exactly after the project slug, created by its
  first `CreateBucket`. A wrong bucket reads as `AccessDenied`, a missing one as
  `NoSuchBucket`.
- **The read cache (`s3/read-cache.ts`) is disposable.** Any failure must fall back
  to the pool, and deleting its directory loses nothing.

## Thumbnails

- **They are `vipsthumbnail` and `ffmpeg` subprocesses, never a native module**:
  `sharp` cannot decode iPhone HEIC and its heap never shrinks. The packages come
  from `apps/api/Dockerfile`; without them every thumbnail fails with only a log
  line.
- The cache (`STORAGE_THUMBNAIL_PATH`) is always safe to delete.
