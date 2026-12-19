# recovery

`merge3`: three-way data merge for `forge-portugal-recovery.md` §7. B is the signed
9 November baseline, P the recovered Pi, H the Hetzner snapshot; the candidate starts as a copy of H.
Python 3 stdlib, plus `psql` and `mongosh` on PATH or `--tool-image-pg` / `--tool-image-mongo`
(docker, `--network host`; set `MERGE3_DOCKER_NETWORK` to use another network). Secrets travel in
environment variables, never argv. Exports hold only hashes and keys; keep `DIR` on private storage.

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
merge3 plan DIR/ledger --pi-dsn "$P_PG" --candidate-dsn "$CAND_PG" --out merge.sql
merge3 apply merge.sql --candidate-dsn "$CAND_PG"             # counts only
merge3 apply merge.sql --candidate-dsn "$CAND_PG" --execute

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
- `https`: `200` or `200~substring`; redirects are not followed; TLS is verified. `--resolver` does not affect it.
- `tcp`: `open`/`closed`. `tls`: expected name must match a SAN (wildcards honoured) and the cert needs at least 14 days left; the chain is not verified.
- `pg`/`redis`/`mongo`: `up`/`down` from an unauthenticated handshake. Prefix a redis/mongo target with `tls://` for a TLS-wrapped port.
- `txt`: the value must be one of the record's strings. Without `--resolver`, txt (and dns CNAME checks) query the nameservers in `/etc/resolv.conf`.
