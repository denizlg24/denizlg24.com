# Recovery tools

| Tool | Does |
| --- | --- |
| `merge3` | Merges two copies of the data that diverged from a known baseline |
| `route-probe` | Checks every hostname and endpoint before, during and after a move |

Both were built for the [return to Forge](../../docs/dr/return-to-forge.md) and
need only Python 3. `merge3` also needs `psql` and `mongosh`, or Docker images
named with `--tool-image-pg` and `--tool-image-mongo`.

## merge3

| Label | Copy |
| --- | --- |
| B | The baseline: the last backup both sides share |
| P | The old host's data, recovered from its disks |
| H | The copy that kept serving |
| C | The candidate: starts as a copy of H and receives P's changes |

Work on copies, never on the serving databases. Export on Linux: macOS cannot read
all file attributes, and exports from the two do not compare.

```sh
# 1. Export each copy with the same --exclude and --config.
merge3 export --label B --out DIR --pg env:B_PG --mongo env:B_MONGO --files ns=/path/b/ns
merge3 export --label P --out DIR --pg env:P_PG --mongo env:P_MONGO --files ns=/path/p/ns
merge3 export --label H --out DIR --pg env:H_PG --mongo env:H_MONGO --files ns=/path/h/ns

# 2. Compare them and review the decisions.
merge3 ledger DIR
merge3 show DIR/ledger --dataset pg/app/public.parent --decision conflict --limit 20

# 3. Write the PostgreSQL changes, read them, then apply. Without --execute, apply only counts.
merge3 plan DIR/ledger --pi-dsn env:P_PG --candidate-dsn env:CAND_PG --out merge.sql
merge3 apply merge.sql --candidate-dsn env:CAND_PG
merge3 apply merge.sql --candidate-dsn env:CAND_PG --execute

# 4. Copy the approved files. Review ns.list.deletes and delete by hand.
merge3 files-list DIR/ledger --dataset files/ns --out ns.list
sudo rsync -aHAXR --checksum --numeric-ids --from0 --files-from=ns.list -- /path/p/ns/ /path/cand/ns/

# 5. Export the candidate and prove nothing is left to merge.
merge3 export --label C --out DIR --pg env:CAND_PG --mongo env:CAND_MONGO --files ns=/path/cand/ns
merge3 verify DIR DIR/ledger --label C
```

Every command ends in `RESULT PASS` or `RESULT FAIL`.

### Secrets

- `merge3` refuses a password on its command line, because other local users can
  read it. Pass `env:NAME`, or use a `--config` file with mode 0600.
- Exports hold hashes and keys. **A plan holds full rows**: keep it private and
  delete it after `apply`.

### What it does not decide

- `collision`, `conflict` and `unknown` never become SQL. They are listed at the
  top of the plan.
- `plan` and `apply` cover PostgreSQL only. Apply MongoDB decisions by hand;
  `verify` reports what is still missing.
- Tables without a primary key or a unique, non-null index are marked `nokey` and
  not compared.

### Safety

- A failed export leaves the previous one untouched.
- A database's transaction aborts if any statement changes other than one row,
  which means H moved after the export.
- It also aborts if a delete would cascade into rows the plan does not delete, or
  null them. `apply` refuses older plans without this check: generate them again.

### Names and options

Datasets are `pg/DB/SCHEMA.TABLE`, `mongo/DB/COLLECTION` and `files/NAME`.
`--pg-db` limits the databases and `--exclude db.schema.table.column` skips a
column; generated columns are skipped already. File comparison covers type, mode,
owner, size, content, links and extended attributes, including POSIX ACLs.

The config is JSON; command-line values win.

| Command | Config keys |
| --- | --- |
| `export` | `pg`, `pg_db`, `mongo`, `files`, `exclude`, `tool_image_pg`, `tool_image_mongo` |
| `plan` | `pi_dsn`, `candidate_dsn`, `tool_image_pg` |
| `apply` | `candidate_dsn`, `tool_image_pg` |

Docker tools use the host's network; `MERGE3_DOCKER_NETWORK` picks another.

## route-probe

```sh
route-probe SHEET --stage current|new|rollback [--only a,b] [--resolver IP] [--timeout S] [--json]
```

Checks each row of a private route sheet for one stage, without signing in
anywhere. `route-sheet.example.tsv` shows the seven tab-separated columns. `-`
skips a row at that stage. Exit 0 means pass, 1 a failed probe, 2 a bad sheet.

| Kind | Expected value |
| --- | --- |
| `dns` | A comma-separated list of IPs or CNAMEs, or `none`. The IPs must match exactly |
| `https` | `200`, or `200~text` to require text in the body. Redirects are not followed |
| `tcp` | `open` or `closed` |
| `tls` | A name on the certificate, which must be valid for 14 more days. The chain is not checked |
| `pg`, `redis`, `mongo` | `up` or `down`. Prefix a Redis or MongoDB target with `tls://` for TLS |
| `txt` | One of the record's strings, or all of them joined |

`--resolver` does not affect `https`.
