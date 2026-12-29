# @repo/vivado-ui

The FPGA synthesis UI, mounted by web and desktop (`packages/admin/src/vivado`)
and by the Forge console (`apps/forge/components/vivado`).

- **Never import `@repo/admin` or `@repo/console`.** Each host passes its
  client, routes, page chrome and platform calls through `VivadoHost`
  (`src/host.tsx`); Forge must not pull in the admin package.
- Client paths are relative to the vivado API root. Bodies are bare JSON.
- **No dialogs.** Destructive actions use `ArmedButton`.
- **Opening a page must not create a terminal.** Only a click does.
- Reads go through `src/query.ts`; a plain cache read goes stale under the
  React Compiler.
- Forge and the admin pages scroll differently, so a surface that owns its
  height (log, files, terminal) passes `bleed` to `Frame`.
- Tailwind sees these classes only through an `@source` line in the host's
  `globals.css`.
