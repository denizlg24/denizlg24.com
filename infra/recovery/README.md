# recovery

`merge3`: three-way data merge for `forge-portugal-recovery.md` §7. B is the signed
9 November baseline, P the recovered Pi, H the Hetzner snapshot; the candidate starts as a copy of H.
Python 3 stdlib, plus `psql` and `mongosh` on PATH or `--tool-image-pg` / `--tool-image-mongo`
(docker, `--network host`; set `MERGE3_DOCKER_NETWORK` to use another network). Secrets travel in
environment variables, never in the argv of `psql`/`mongosh`; `merge3` itself still receives any DSN you pass on its own
command line (`--pg`, `--mongo`, `--pi-dsn`, `--candidate-dsn`), visible to local users in the process list, so use `--config`
(mode 0600) for `export` and run `plan`/`apply` on a host you alone use. Exports hold only hashes and keys; keep `DIR` on
private storage. A plan (`merge.sql`) holds full Pi row contents: it is created 0600 and written in a single publish, keep it in
restricted storage (`umask 077`) and delete it after `apply`.

## Order

```bash
# §7 step 3: one export per copy, same --exclude / --config for all
merge3 export --label B --out DIR --pg "$B_PG" --mongo "$B_MONGO" --files ns=/path/b/ns
merge3 export --label P --out DIR --pg "$P_PG" --mongo "$P_MONGO" --files ns=/path/p/ns
merge3 export --label H --out DIR --pg "$H_PG" --mongo "$H_MONGO" --files ns=/path/h/ns

# §7 step 4: decision ledger (DIR/ledger, summary.tsv)
merge3 ledger DIR
merge3 show DIR/ledger --dataset pg/app/public.parent --decision conflict --limit 20

# §7 step 5: reviewable SQL for pi-change / pi-delete, then apply to the candidate
merge3 plan DIR/ledger --pi-dsn "$P_PG" --candidate-dsn "$CAND_PG" --out merge.sql   # add --tool-image-pg IMAGE without host psql
merge3 apply merge.sql --candidate-dsn "$CAND_PG"             # counts only
merge3 apply merge.sql --candidate-dsn "$CAND_PG" --execute   # add --tool-image-pg IMAGE without host psql

# §7 step 6: file trees; deletes are reviewed and removed by hand
merge3 files-list DIR/ledger --dataset files/ns --out ns.list     # ns.list + ns.list.deletes, NUL-delimited
sudo rsync -aHAXR --checksum --numeric-ids --from0 --files-from=ns.list -- /path/p/ns/ /path/cand/ns/

# §7 step 7: export the candidate as C; zero additional changes expected
merge3 export --label C --out DIR --pg "$CAND_PG" --mongo "$CAND_MONGO" --files ns=/path/cand/ns
merge3 verify DIR DIR/ledger --label C
```

Every command ends in `RESULT PASS|FAIL <command>`.

## Notes

- Postgres: every connectable database on each `--pg` server (`--pg-db` restricts). Key is the primary key
  (else an all-NOT-NULL unique index) as a jsonb array; tables with neither are `nokey` in the manifest.
  Generated columns are excluded automatically, others with `--exclude db.schema.table.column`.
  Partition children are skipped: the partitioned parent covers them.
- File digests cover type, mode, owner, size, content and symlink target; extended attributes, ACLs and hard-link
  relationships are not hashed, so a change confined to those is neither listed nor caught by `verify`.
- Dataset ids are `pg/DB/SCHEMA.TABLE`, `mongo/DB/COLLECTION`, `files/-/NAME` (`files/NAME` also accepted by `show`).
- `plan` and `apply` are Postgres only; `files-list` covers file trees. Mongo documents are decided in the
  ledger and applied by hand; `verify` reports anything unapplied as pending.
- `collision`, `conflict`, `unknown` never produce SQL; they are listed as comments at the top of the plan.
- A plan aborts a database's transaction if any statement affects other than one row (H moved since export).
- Config file (`--config`, JSON): `pg`, `pg_db`, `mongo`, `files` (object or `NAME=PATH` list), `exclude`,
  `tool_image_pg`, `tool_image_mongo`.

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
