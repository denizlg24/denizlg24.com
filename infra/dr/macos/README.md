# Mac backup copies (retired)

**Not in use.** These scripts copied the backup repositories to a Mac over SSH
and into iCloud Drive. No iCloud copy exists any more. Copies go to the recovery
drive instead: see [where the copies are](../../../docs/dr/README.md#where-the-copies-are).

Do not run `install`: it starts a menu bar app that copies every hour. To turn off
an old installation:

```sh
infra/dr/macos/uninstall
```

The files stay because other tools still refer to them:

| Used by | For |
| --- | --- |
| `infra/dr/recover --source icloud` | Reads the iCloud copy, so it has nothing to restore |
| `infra/dr/status` | Prints this bridge's status, not that of the current backups |
| `infra/status/install-macos.py` | Reports the menu app to the status page |
| `infra/dr/tests/` and the CI ShellCheck step | Cover the scripts |
