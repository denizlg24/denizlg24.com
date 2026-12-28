# SMB drives

Two shares, `Personal` and `Shared`, over the merged namespace. The API writes the
same tree directly, and smbd never hears about it. Most rules here follow from that.
`harness/` runs the config in Docker against a mergerfs tree (`run.sh up new`,
`coherence.py`, `variants.sh`); `tests/run.sh` is what CI runs.

No release installs this. After changing the config, a script or a unit, run
`infra/scripts/install-posix-smb-host.sh` on the host by hand.

## Config that must not change

- **No leases, oplocks or durable handles**, directory leases included. A client
  holding one serves a replaced file from its cache, and the server has no way to
  revoke it.
- **Freshness comes from change notification**, which does see the API's writes. A
  Mac program that polls a folder can still lag about 30 s, and a file held open
  shows its old version until closed. macOS tells versions apart by size and mtime,
  so a replacement must never keep both.
- **`fruit:convert_adouble` off**: on, listings are about ten times slower.
  **`readdir_attr:aapl_finder_info` on**: off, macOS shows every label as unset.
- **`streams_xattr` on**: macOS copies of tagged files need it, and small files are
  three times slower without it.
- **`socket options` keeps `TCP_NODELAY`**: setting the option replaces Samba's
  default, and losing it costs a third of write throughput.
- **`Personal` is a root-owned symlink per device, found by `%U`.** Never a per-user
  `include`: smbd reloads the connection at each logon, so a second user would
  repoint the first one's share.
- **`rpcd_lsad` stays hidden by the unit.** It lets any device list the others and
  change its own password.

Benchmark listings with Finder's own API (`getattrlistbulk`), not `ls -l`, which
costs a round trip per file.

## Devices

- **Secrets are shown once** and live only in Samba's passdb. DR carries an export.
- **A restore does not re-enable devices.** SMB refuses to start until
  `posix-smb-accounts.sh --execute pending` has been reviewed and `confirm` run.
- **When rolling back the API or the metadata service, disable SMB first**:
  `systemctl disable --now deniz-cloud-storage-smb-guard.timer deniz-cloud-storage-smb`.
  Revocation runs through both, and an older one leaves revoked devices working. A
  unit that is only stopped returns with the next storage target start.

## Space

- The hot volume has no quota. The guard stops smbd below `DENIZ_SMB_MIN_FREE_GIB`
  (10) and starts it again a little above.
- ext4 gives a file about one block of xattrs. When a protected attribute does not
  fit, the metadata service moves the largest client stream to
  `/var/lib/deniz-cloud/smb-host/streams` and logs `client-stream-stashed`. Nothing
  there is ever deleted, and past its limit writes are refused. One stream over
  about 4 KB fails as "disk full".
