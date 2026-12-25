# packages/cloud-core

## Serving and reading files

- **Never read `c.res` before `await next()` in Hono middleware.** Doing so makes
  Hono rebuild the response via `new Response(res.body, res)`, which converts a
  `Bun.file()` blob into a stream, drops `Content-Length`, forces chunked encoding
  and loses `sendfile`. Large downloads then buffer in userspace until the process
  is OOM-killed. `packages/cloud-core/src/middleware/cors.ts` exists solely because
  `hono/cors` does this.
- **Serve files as `Bun.file()` / `.slice()`, never a hand-rolled ReadableStream.**
  Measured on a 5.8 GB file to a slow client: BunFile 36 MB steady, pull-stream
  607 MB then OOM. Keep `idleTimeout: 0` in `apps/api/src/index.ts`.
- **Never read a large file with `Bun.file(path).stream()` either.** Reading a
  629 MB file grew RSS by 680 MB that `Bun.gc(true)` would not reclaim; an
  `fs.open()` descriptor read into one reused `Buffer` grew it by 3 MB. This is
  why `writeArchive` and `computeChecksum` look the way they do. Anything that
  has to pass file bytes through JS — hashing, ZIP building, copying — reads
  through a descriptor into a fixed buffer, and multi-file work (ZIP downloads)
  is staged to disk first and then served as a `Bun.file()`.

## Storage

- **Storage files must be owned by uid 1000.** The API runs unprivileged as `bun`;
  anything written as root makes deletes, renames and uploads fail with EACCES
  while reads keep working.
- **S3 buckets are directories under `<SSD>/.s3-v2` with a `bucket.json`.** A
  per-project credential is restricted to one bucket named exactly the project
  slug, and that bucket is not created at provisioning time — the first
  `CreateBucket` makes it. Wrong bucket reads as `AccessDenied`, missing bucket as
  `NoSuchBucket`.
- **The S3 read cache is app-level and disposable** (`s3/read-cache.ts`, plan 040
  §4). `S3_READ_CACHE_DIR` turns it on (unset = off, behaviour unchanged);
  `S3_READ_CACHE_MAX_BYTES` is the high-water mark (default 50 GiB, evicts to
  80%). Entries are keyed `bucket/key@etag`, admitted on the second whole-object
  GET within 24 h for objects up to 64 MiB, filled in the background and verified
  against the etag. Any cache failure serves from the pool; deleting the
  directory loses nothing. Series are `s3_read_cache_*` on the API's `/metrics`.
- **Nightly tiering is two tasks, and only one is right for a deployment.**
  `tiering_pass` is the legacy mover (SSD tree ↔ flat UUID store on the HDD);
  `namespace_tiering` is the broker one (same relative path on both branches,
  moved by the privileged host service). `seedDefaultOpsTasks` seeds whichever
  matches `STORAGE_NAMESPACE_MODE` and disables an enabled legacy row on a
  broker box; `/storage/tiering` and the `/disks` panel resolve the type the
  same way. Anything new that names `tiering_pass` literally will silently do
  nothing in production once the broker cutover lands. `namespace_checksum` is
  seeded alongside the broker one, an hour earlier, and is what makes it able to
  move anything at all.
- **The broker pass only moves on the watermark.** Age and size choose *which*
  files go, never *whether* any do. Both branches carry the same path, so
  demoting off a half-empty SSD relocates data for no reason. The legacy pass
  demotes on age or size alone because HDD placement there is also the
  addressing scheme.
- **Age and size rank the batch, they no longer filter it.** They used to be
  ANDed into `selectDemotions`, which let them decide *whether* after all: a
  namespace whose big files were recent and whose old files were small stayed
  above the high watermark forever with the pass reporting nothing to do. Files
  a rule names go first (`large`, then `cold`), and the coldest of the rest fill
  the rest of the gap under `watermark`, which is the only reason that can reach
  the target on its own. `planReason` on the report row says which applied —
  distinct from `reason`, which is why a non-`moved` outcome happened.
- **Nothing tiers until `namespace_checksum` has run.** A tier move verifies the
  copy against the recorded checksum, and only an API upload writes one: an
  entry adopted from SMB is stamped `checksumState: "pending"` and stays there.
  `recordChecksum` — the one operation that reaches `verified` — had no caller at
  all, so 81% of the store was unmovable regardless of disk pressure, and
  `assign`'s comment about the projector recomputing it described work that was
  never written. The backfill hashes those rows through the broker mount with
  `computeChecksum` and stamps the xattr over the socket, so the value survives
  re-projection. `verified` on the tiering report is what separates "nothing
  needs moving" from "nothing *can* move yet". A checksum the host proves stale
  (`deferred` / `source-changed-during-copy`, which is what an SMB overwrite
  leaves behind) is cleared so the next backfill recomputes it.
- **`files.tier` is a hint in broker mode, not a fact.** The projector never
  writes it; the branch holding the path is the authority. The pass over-reads
  by `placementLookahead`, asks `tier-locate` where each path actually is, and
  repairs stale rows before selecting — otherwise one drifted row leads every
  batch forever.
- **`STORAGE_MIGRATION_MODE` and `STORAGE_RESTORE_ACTIVE` need a container
  restart.** They are read once when `storageConfigFromEnv` runs. Setting one
  mid-restore does nothing until the API bounces, so bounce it — or disable the
  task — before starting the work they are meant to guard.
- **Branch tiering ops answer UNAVAILABLE until the host declares its roles.**
  `STORAGE_SSD_BRANCH_PATH` / `STORAGE_HDD_BRANCH_PATH` on
  `apps/storage-metadata`, both or neither. Unset means the pass reports
  `blockedBy: branch-usage-unavailable` — it never reads that as an empty
  namespace. And as with every change to that service, the host binary must be
  live before the API starts calling a new op — the terminal release lands
  without approval, the API release waits for one, so pushing both together
  gives the right order.
- **`tiering_pass` is live** as of 2026-07-26: enabled, `0 3 * * *`,
  `dryRun: false`. The gate it used to sit behind — review a dry run before
  arming it — has been passed. It genuinely relocates data between physical
  disks on every run, so treat changes to `packages/cloud-core/src/storage/tiering.ts`
  and to the watermark/age/size thresholds as production changes, and rehearse
  with a dry run first (`/disks` has the button, or set `dryRun: true` on the
  task config).
- **A tiering pass that fails on individual files still reports `completed`.**
  Per-file failures land in `metadata.tieringReport.failures`, not in the run
  status, so no task-failure notification fires for them. Read the report, not
  just the status.
- **A missing source blob is no longer a failure — the pass resolves it.**
  `ENOENT` on the copy routes into `resolveMissingSource`, which reports the
  file as `vanished` (row gone or moved since the batch was listed — the
  concurrent-delete race), `healed` (a verified blob was already at the
  destination, so the row is repointed), or `orphaned` (gone from both tiers,
  so the row is deleted and dropped from Meili, and a `tiering_orphaned`
  notification fires). Reaping requires the tier root to be non-empty: an
  unmounted disk makes every blob look deleted, and that path reports a failure
  instead of emptying the `files` table.
- **`files.mime_type` is null for most of the namespace, so nothing may key a
  decision on it alone.** It comes from a protected xattr only an API upload
  writes; 81% of rows have none, and 19 more carry a bare
  `application/octet-stream` from a tus client that did not care. With `nosniff`
  on, declaring that made every image, clip and PDF written over SMB unviewable.
  `mimeTypeForFilename` in `packages/schemas/src/cloud/file-types.ts` is the one
  table both sides use — `fileResponse` to declare a Content-Type and the storage
  app's `fileKind` to pick a renderer, which is why that classifies on the
  extension first and the MIME second. `isActiveContent` runs against the
  *resolved* type, so a derived `image/svg+xml` is still forced to download.
  An unknown extension is not refused: the preview reads a bounded head and
  decides text or binary from the bytes.
- **Thumbnails are subprocesses, and the cache is derived data.**
  `packages/cloud-core/src/storage/thumbnails.ts` spawns `vipsthumbnail`
  (images, PDFs; `vips-heif` for iPhone HEIC) and `ffmpeg` (a video poster
  frame) with `nice -n 10`, two at a time, 20 s each, into
  `STORAGE_THUMBNAIL_PATH` (default `<SSD>/.thumbs`), keyed
  `<w>/<id[0..2]>/<id>-<size>-<mtime>.webp`. Never a native module: `sharp`'s
  libvips cannot decode HEVC HEIC and its heap never shrinks. The API image
  installs `vips-tools vips-heif vips-poppler ffmpeg`; without them every
  thumbnail is a logged failure and the tile shows the glyph. `thumbnail_backfill`
  (nightly, 2 000/run) and `thumbnail_gc` (weekly) are seeded at boot — their
  enum values are migration **0046**, applied by hand before the API rolls.
  Upload finalize and the projector push ids onto `storage:thumbnails:warm` in
  Redis; one worker drains it. `rm -rf` of the cache is always safe.
- **A folder created through the API is stamped on create**, and adoption
  consults the projection before minting: a row at the path inserted in the
  last 60 s lends its id (`adoptWithProjectionClaim`). Before this, the watcher
  re-minted every new folder and the id the client held answered 404 until a
  refresh.

## Where a site's environment comes from

`deploy_targets.settings_source` picks the resolver for a site's next
deployment. `legacy`: `deploy_env_vars` and Envoy. `platform`: the settings
documents, so a removed key is gone.

- **Documents.** `default` is read by every deployment; `production`, `preview`
  or an environment's name is read by that slot only and wins key by key. A
  production secret in `default` reaches previews.
  A `platform` site with no `default` document does not deploy
  (`PLATFORM_SETTINGS_MISSING`).
- **What `platform` still takes from legacy rows** (`isProvidedEnvRow`):
  bindings and templates made only of `deployment.*`, `project.*`, `s3.*` and
  `search.meilisearch.*`, which no setting can express; a setting of the same
  key wins. Literals, `database.*` bindings and Envoy are not read. `PORT` and
  `NODE_ENV` are the agent's, not either source's.
- **`@resource(name)`** is a database in the site's group, else one connected
  to its project (`findReferencedResource`). A connection's scope holds: a
  production-only one does not resolve in a preview, and the deploy fails.
  Previews and environments also need a connection for an in-group database,
  unless their own document names it.
- **`platform-vault-import`** puts each legacy row in the document its scope
  names and turns `database.*` bindings into references
  (`binding-import.ts`). Sites already on `platform` are not written.
- **Switching** compares both sources per slot by key name and refuses
  unaccepted differences (`settings-source.ts`). It deletes nothing. Writers of
  anything it compares take `lockSiteSettings`. With `preview_deploys` off the
  preview slot is skipped (`inUse: false`) only if the current source cannot
  resolve it: manual deploys and `@forge deploy` still build previews.

## SMB drives

Human shares only (`Personal`, `Shared`); the API always reads the tree
directly. Server config is `infra/samba/posix-storage-smb.conf`, installed by
`infra/scripts/install-posix-smb-host.sh`; `infra/samba/harness/` runs it in
Docker against a mergerfs namespace (`run.sh up new`, `coherence.py`,
`variants.sh`).

- **No leases, oplocks or durable handles.** An API rename or unlink raises
  nothing Samba can act on, not even a kernel lease break, so a client holding
  a lease serves the replaced file from its cache (over 45 s measured). They
  save macOS no round trips over an open and a re-open together. The same holds
  for directory leases on Samba 4.25.
- **Freshness comes from change notification.** inotify sees the API's writes
  through mergerfs, so a watched folder updates at once. A Mac program that
  re-lists without watching can lag 30 s, whatever the server does. A file held
  open on a Mac keeps showing the old version there until it is closed.
  macOS tells versions apart by size and mtime, so a replacement must never
  carry over both.
- **`fruit:convert_adouble` stays off, `readdir_attr:aapl_finder_info` on.**
  Conversion probes for a `._` sidecar at every entry and made listings about
  ten times slower; without Finder info macOS shows every label as unset.
  Sidecars from before native streams keep their tags to themselves until a Mac
  lists their folder once with conversion on (`smbclient` does not trigger it).
- **Benchmark listings with `getattrlistbulk` or Foundation, not `ls -l` or
  `stat` in a loop.** Finder's API gets 2,000 files in about 25 requests; a
  per-file `stat` costs a round trip each. A cold open is three (create, read,
  close), four when the app calls `fstat`, and no server option changes that.
- **The API never rewrites bytes in place** (it publishes new inodes), and
  refuses to replace or delete a file a client holds open for writing
  (`FILE_IN_USE`).
- **The tiering mover swaps under an `F_SETLEASE` write lease**
  (`storage/file-lease.ts`), so a file open anywhere is deferred.
- **`streams_xattr` is on**: macOS copies of tagged files need named streams,
  and without them small-file creation was three times slower. Client streams
  live in `user.DosStream.*`, apart from the protected `security.*` keys; the
  mover copies them.
- **`socket options` must keep `TCP_NODELAY`**; dropping it cost a third of
  write throughput. UIs hide `._*` and `.DS_Store`.
- **Device secrets are reveal-once** and live only in Samba's passdb. DR
  carries them as an export under `/var/lib/deniz-cloud/smb-host/accounts`,
  imported by the installer.
- **Personal is a root-owned symlink per device**
  (`/srv/deniz-cloud/smb-personal/<principal>`), reached through `%U` in the
  share path. A per-user `include` is unsafe: smbd reloads the whole connection
  at each logon, so a second user repoints the first one's share.
- **A restore does not re-enable devices.** Imported accounts are disabled and
  SMB refuses to start until `posix-smb-accounts.sh --execute pending` has been
  read, unwanted ones revoked, and `confirm` run.
- **Disable SMB before anything else when rolling back** the metadata service or
  the API (`systemctl disable --now deniz-cloud-storage-smb-guard.timer
  deniz-cloud-storage-smb`; a unit that is only stopped comes back with the next
  storage target start). Revocation runs through both, and an older one leaves
  revoked devices working. The installer refuses a metadata service without
  `smb-principals`, and `install` re-enables both units.
- **The hot volume has no quota**; ext4 project quota can only be enabled
  unmounted. The guard stops smbd below `DENIZ_SMB_MIN_FREE_GIB` (10) free on
  `/mnt/ssd` and starts it again 2 GiB above.
- **Identity beats client streams.** ext4 gives a file about one block of
  xattrs; when a protected attribute does not fit, the largest
  `user.DosStream.*` is moved to `/var/lib/deniz-cloud/smb-host/streams` (one
  file per stream, its original path and stream name appended to `streams.jsonl`
  beside the directory,
  `client-stream-stashed` in the journal; refused with
  `client-stream-stash-full` past 1 GiB, and nothing there is ever deleted). A single stream
  over about 4 KB is still refused with "disk full" (`ea_inode` would fix it
  and needs a remount).
- **`rpcd_lsad` is hidden from smbd** by the unit: it serves SAMR, which let any
  device list every other and change its own password.

## Forge environments and branch rules

A deploy target has three kinds of slot, and `deployments.kind` names which:
`production`, `environment` (a named custom environment such as staging) and
`preview`. `resolveBranchRoute` in `packages/cloud-core/src/deploy/environments.ts`
owns the whole branch-to-slot decision — production branch first and
unconditionally, then the highest-priority matching branch rule, then a preview.

- **`kind === "production"` almost never means what it used to.** The two places
  that genuinely mean production are custom domains, which only production
  carries, and promote, which only production is the target of. Everywhere else
  — routing, DNS GC, capacity, apply-env ordering, the preview auth gate — the
  question is stable-vs-ephemeral, and `isStableDeploymentKind` is that test.
- **An environment owns a hostname, not a domain row.** `deploy_domains` stays
  production-only. An environment is reached at a generated
  `<slug>-<env>-<random>.<zone>` stored on its own row, provisioned once at
  creation. That is what keeps promoting to production a real operation.
- **A capacity slot is `(target, kind, environment)`.** Each environment is
  charged the host's memory continuously, exactly like production — that is the
  real cost of adding one on a Pi. `supersedeOlderDeployments` keys on the same
  triple: without the environment, staging going ready supersedes the live `qa`
  container.
- **The `environment` env-var scope names one environment**, through
  `environmentId`. A staging deployment resolves `all` plus its own rows and
  never production's — inheriting them would hand staging the live database.
  The same reasoning maps `kind: "environment"` onto the *preview* side of a
  resource connection's scope.
- **An `isolated` environment reads only what names it**: its own settings
  document and env rows, never `default`, scope `all` or Envoy, whatever the
  site's `settings_source`. `PUT .../sites/{name}/environments/{env}` (dz's
  Terraform provider) creates only these and refuses to change any other; CI's
  `dev` token can deploy nowhere else.
- **`promoteFrom` on a site deploy runs an isolated environment's image in
  production** (`findPromotableImage`): same commit, became ready, has a
  `deployment_images` row. The image is frozen in the new row's `build_spec`; a
  retry or rollback of that run builds from source. This is not Forge's Promote,
  which moves the running container with its old environment.
- **A custom environment is gated like a preview, not like production.** Only
  production is public; `authorizePreviewRequest` tests `kind === "production"`.
- **Adding an enum value and using it need two migrations.** Postgres allows
  `ALTER TYPE ... ADD VALUE` in a transaction but refuses to let the new value
  be used in the same one, which is why `0037` holds only the two `ADD VALUE`
  statements and `0038` holds everything that compares against `'environment'`.
- **A manual deploy no longer chooses its kind.** `POST /targets/:id/deployments`
  derives it from the branch, so deploying the `staging` branch by hand lands in
  staging. The `kind` field on the input is accepted and ignored.
