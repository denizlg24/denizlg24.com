# recovery

`merge3`: three-way data merge for `forge-portugal-recovery.md` §7. B is the signed
9 November baseline, P the recovered Pi, H the Hetzner snapshot; the candidate starts as a copy of H.
Python 3 stdlib, plus `psql` and `mongosh` on PATH or `--tool-image-pg` / `--tool-image-mongo`
(docker, `--network host`; set `MERGE3_DOCKER_NETWORK` to use another network). A password never goes on any command line. `psql`/`mongosh` get secrets through their environment, and `merge3` itself
refuses a DSN or URI with a password on its own argv (`--pg`, `--mongo`, `--pi-dsn`, `--candidate-dsn`), since local users can read
the process list. Pass `env:NAME` instead (the value is read from that environment variable) or put the value in a
`--config` file (mode 0600; accepted by `export`, `plan` and `apply`; config values may also be `env:NAME`). A DSN without a
password (`PGPASSWORD`, `.pgpass`, trust auth) is fine on argv. Exports hold only hashes and keys; keep `DIR` on
private storage. A plan (`merge.sql`) holds full Pi row contents: it is created 0600 and written in a single publish, keep it in
restricted storage (`umask 077`) and delete it after `apply`.

## Order

```bash
# §7 step 3: one export per copy, same --exclude / --config for all
merge3 export --label B --out DIR --pg env:B_PG --mongo env:B_MONGO --files ns=/path/b/ns
merge3 export --label P --out DIR --pg env:P_PG --mongo env:P_MONGO --files ns=/path/p/ns
merge3 export --label H --out DIR --pg env:H_PG --mongo env:H_MONGO --files ns=/path/h/ns

# §7 step 4: decision ledger (DIR/ledger, summary.tsv)
merge3 ledger DIR
merge3 show DIR/ledger --dataset pg/app/public.parent --decision conflict --limit 20

# §7 step 5: reviewable SQL for pi-change / pi-delete, then apply to the candidate
merge3 plan DIR/ledger --pi-dsn env:P_PG --candidate-dsn env:CAND_PG --out merge.sql   # add --tool-image-pg IMAGE without host psql
merge3 apply merge.sql --candidate-dsn env:CAND_PG             # counts only
merge3 apply merge.sql --candidate-dsn env:CAND_PG --execute   # add --tool-image-pg IMAGE without host psql

# §7 step 6: file trees; deletes are reviewed and removed by hand
merge3 files-list DIR/ledger --dataset files/ns --out ns.list     # ns.list + ns.list.deletes, NUL-delimited
sudo rsync -aHAXR --checksum --numeric-ids --from0 --files-from=ns.list -- /path/p/ns/ /path/cand/ns/

# §7 step 7: export the candidate as C; zero additional changes expected
merge3 export --label C --out DIR --pg env:CAND_PG --mongo env:CAND_MONGO --files ns=/path/cand/ns
merge3 verify DIR DIR/ledger --label C
```

Every command ends in `RESULT PASS|FAIL <command>`.

## Notes

- Postgres: every connectable database on each `--pg` server (`--pg-db` restricts). Key is the primary key
  (else an all-NOT-NULL unique index) as a jsonb array; tables with neither are `nokey` in the manifest.
  Generated columns are excluded automatically, others with `--exclude db.schema.table.column`.
  Partition children are skipped: the partitioned parent covers them.
- File digests (format `v2`) cover type, mode, owner, size, content, symlink target, every extended attribute (names in byte
  order; on Linux POSIX ACLs are `system.posix_acl_*` attributes, so they are covered) and hard-link structure (the set of
  in-tree paths sharing an inode, so adding or removing a link changes every member). NFSv4 and macOS ACLs are not
  attributes and are not hashed. A platform without `os.listxattr` (macOS) exports format `v2-noxattr` with a warning;
  `ledger` marks a files dataset unknown when its labels differ in digest format, and `verify` fails on an H/C mismatch,
  so export all labels on Linux.
- `export` stages a whole generation in `DIR/.merge3-stage-LABEL.*` and swaps it into `DIR/LABEL` only after every dataset and
  the manifest are written. A failed or interrupted export leaves the previous `DIR/LABEL` untouched and removes its staging.
- Dataset ids are `pg/DB/SCHEMA.TABLE`, `mongo/DB/COLLECTION`, `files/-/NAME` (`files/NAME` also accepted by `show`).
- `plan` and `apply` are Postgres only; `files-list` covers file trees. Mongo documents are decided in the
  ledger and applied by hand; `verify` reports anything unapplied as pending.
- `collision`, `conflict`, `unknown` never produce SQL; they are listed as comments at the top of the plan.
- A plan aborts a database's transaction if any statement affects other than one row (H moved since export).
- Before each planned `DELETE`, the plan checks inside the same transaction, from `pg_constraint`, every foreign key with
  `ON DELETE CASCADE`, `SET NULL` or `SET DEFAULT` that references the table; if a dependent row still exists the whole
  database's transaction aborts. Planned child deletes run first, so only dependents the plan does not delete trip it
  (H-only children are never removed or nulled). A self-referencing table whose parent row is deleted before its children aborts
  as well. `apply` refuses a plan that deletes rows without this guard (an older plan: regenerate it).
- Config file (`--config`, JSON): `export` reads `pg`, `pg_db`, `mongo`, `files` (object or `NAME=PATH` list), `exclude`,
  `tool_image_pg`, `tool_image_mongo`; `plan` reads `pi_dsn`, `candidate_dsn`, `tool_image_pg`; `apply` reads `candidate_dsn`,
  `tool_image_pg`. A command-line value wins over the config.

## route-probe

`route-probe SHEET --stage current|new|rollback [--only a,b] [--resolver IP] [--timeout S] [--json]`

Re-checks every row of the private route sheet for one stage (stdlib Python 3.9+, unauthenticated probes only).
`route-sheet.example.tsv` shows the 7 tab-separated columns: `name kind target expect_current expect_new expect_rollback note`.
Kinds: `dns https tcp tls pg redis mongo txt`; `-` skips the row at that stage. Exit 0 pass, 1 a probe failed, 2 bad sheet/usage.

- `dns`: expect a comma list of IPs and/or CNAME names, or `none`. IPs must equal the observed set per address family named; names must be among the observed CNAMEs.
- `https`: `200` or `200~substring`; redirects are not followed; a bare target defaults to HTTPS, `https://` verifies TLS, an explicit `http://` target is plain HTTP. `--resolver` does not affect it.
- `tcp`: `open`/`closed`. `tls`: expected name must match a SAN (wildcards honoured) and the cert must already be valid and have at least 14 days left; the chain is not verified.
- `pg`/`redis`/`mongo`: `up`/`down` from an unauthenticated handshake. Prefix a redis/mongo target with `tls://` for a TLS-wrapped port.
- `txt`: the value must equal one of a record's strings or the concatenation of its strings. Without `--resolver`, txt (and dns CNAME checks) query the nameservers in `/etc/resolv.conf`.
