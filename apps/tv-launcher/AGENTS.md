# Home, the living-room TV's launcher

`com.denizlg24.home` replaces Google's launcher on one Google TV (Android 14,
1.4 GB RAM, 32-bit). It carries no copy: a clock, app names, what was last watched
and three system entries. Not a bun workspace.

- Kotlin with plain Android views built in code. No AndroidX, Compose, React
  Native or dependencies: the launcher exists to free memory the stock one used.
- The look is Stream's (`apps/stream-mobile/src/ui/theme.ts`), its typography rules
  included. No banners, tiles or boxes; the only image is the wallpaper, by owner
  decision, so watched items carry no artwork.
- The bundled wallpaper is "Tallinn Christmas Market at night in snow" by jonathan
  exon, CC BY-SA 3.0, from Wikimedia Commons, scaled down. Keep the attribution.
- Settings opens with `FLAG_ACTIVITY_CLEAR_TASK`, or it resumes wherever it was
  left, such as a developer toggle.
- The window focuses the system row before the apps load; `renderApps` moves focus
  to the first app once (`placed`).

## Continue watching

Google TV's own rows need a privileged permission, so there are two sources, and a
published list replaces the observed entry for the same app:

- Published: an app broadcasts `com.denizlg24.home.action.PUBLISH_WATCHING` with
  its identity shared. The list is filed under the sending package, and an item's
  `uri` is only ever opened with `setPackage` of that sender. Keep that check:
  any app can send the broadcast. Stream's side is
  `apps/stream-mobile/src/lib/launcher.ts`.
- Observed: `MediaWatcher` is a notification listener only because that is what
  lets a normal app read media sessions. Choosing an entry opens the app, not the
  episode.

## Installing

`scripts/tv.sh <host:port> install | provision [packages] | restore`

- Releases are signed with the local debug key; another key means uninstalling
  first, which loses the row order and the watched list.
- `provision` disables the stock launcher and `setupwraith` together. Disabling the
  launcher alone hands Home to setupwraith, whose priority a third-party app cannot
  match, and the HOME role does nothing while the stock launcher is enabled. The
  stock Quick Settings panel goes with it; `restore` brings both back.
- Wireless debugging picks a new port after every toggle or restart;
  `adb tcpip 5555` gives one that lasts until the next restart. The TV's VPN does
  not reconnect by itself after a restart.
- Check what has focus (`uiautomator dump`) before sending OK from a script.
