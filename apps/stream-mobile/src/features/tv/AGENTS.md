# Google TV

Core React Native only, without `react-native-tvos`: focus is Android's own, OK is
`onPress`, other keys come from `onHWKeyEvent` (`remote.ts`) and Back from
`BackHandler`. The TV is slow, and most rules here exist because breaking them
dropped key presses.

## Focus

- Moving focus must re-render nothing. `Focusable` animates with shared values,
  and what the remote rests on lives in the `useSpotlight` store, read only by the
  backdrop and spotlight. Putting the focused title in screen state re-renders
  every poster on every press.
- Up and Down between rows never touch JavaScript. Each `TvRow` is a native
  `FocusRow` (`modules/stream-tv`, `FocusRowView.kt`) that offers only its
  remembered tile. Do not bring back JS interception with `hasTVPreferredFocus`.
- A row can be entered only while mounted, so `browse-screen.tsx` mounts
  `MOUNT_AHEAD` rows past the deepest reached and never unmounts one.
- Lists run with `scrollEnabled={false}` and `scrollsChildToFocus={false}` and
  scroll with `scrollTo` after focus moves. The last tile traps Right.
- The billboard's buttons are focusable only while it or the first row has focus;
  otherwise they win Up from every row.
- Give a `Focusable` a `focusKey` so `FocusMemory` can restore it when Right
  leaves the rail in `TvShell`.
- Leave `FOCUS_ROOM` around rows so a lifted item is not clipped. The system focus
  highlight is off through `plugins/with-android-tv.js`.
- TV images use `cachePolicy="memory-disk"`; the disk-only default decodes a
  poster again on every return.

## Player

- Focus never reaches the provider's page, adverts included: hidden controls leave
  a full-screen catcher focused, and the WebView is `focusable={false}`.
- The provider builds its player only on a real tap, and Android injects scripts
  only into the top frame, so the native module dispatches a touch.
- `EmbedSurface` is memoised with stable callbacks because the clock ticks twice a
  second. Fix the subtitle choice once the WebView opens; a refetched list must
  not reload it. Changing subtitles reloads the embed and seeks back.
- The provider's title strip and control bar are pushed off screen, so Subtitles
  is our own menu passing `sub_url`.

## Sign-in and the home screen

- Sign-in is the device code flow. The Stream client's `grant_types` must include
  `urn:ietf:params:oauth:grant-type:device_code`.
- Continue watching is broadcast to `apps/tv-launcher` (`src/lib/launcher.ts`,
  `publishWatching`). The payload, the `com.denizlg24.home` action and the
  manifest `<queries>` entry must match that app.
