# Stream for iPhone, Android and Google TV

Client for `apps/stream`'s `/api/v1` (`com.denizlg24.stream`). One APK serves
phones and Google TV; `Platform.isTV` picks the navigator (`app/tv/*`, see
`src/features/tv/AGENTS.md`). Expo SDK 57. Family-facing: plain language,
friendly empty states and guidance on every dead end. Wire types come from
`@repo/schemas/stream`.

## Look

- Local UI kit in `src/ui`, dark only. `@repo/native-ui` is not used: its colours
  are iOS only and its palette belongs to the admin apps.
- Weight comes from the font family, never `fontWeight`, which Android fakes.
  Fonts resolve by PostScript name on iOS and by file name on Android.
- Owner's typography rules: no eyebrow labels, tracked uppercase, section
  numbering, italic pull-quotes, monospace, or Unicode glyph in place of an icon.
  Ratings are a filled Lucide `Star`; facts are separated by space, not dots.

## Sign-in

- `@denizlg24/auth/client` with configuration from
  `GET /api/public/native-auth`, stored so a cold start offline still finds the
  session. The redirect is `com.denizlg24.stream:/oauth/callback`.
- `lib/polyfills.ts` supplies the browser APIs the SDK needs and must stay the
  first import of the root layout.
- The SDK's exports point at `dist/`, which a clone lacks. The scripts build it
  first; typecheck through `bunx turbo typecheck --filter=stream-mobile`, never by
  rebuilding it inside `typecheck`, which races other packages reading `dist/`.
- `lib/member-status.ts` decides what a failed `/me` means. 403 is "not on the
  list", 409 is setup, and offline or 503 is a retry screen, never a sign-out.

## Phone

- `lib/audience.ts` holds who is watching. Profile-scoped routes use the first
  seated profile; `?profiles=` routes take everyone.
- A profile's `layout: "classic"` now means larger text, through
  `TextScaleContext`. It no longer picks a navigator.
- `modules/stream-tv` is Android only. A change under `modules/`, `plugins/` or
  `app.config.ts` needs a native rebuild.
- No `PlatformColor`, `ActionSheetIOS`, `Alert.prompt` or toolbar buttons
  anywhere; `Alert.alert` is the only system dialog.

## Player

- The provider's page runs in a WebView: block popups and top-level navigation,
  and never pass app credentials in. Save progress only from validated
  `PLAYER_EVENT` messages (`embed-player.tsx`), for everyone on the sofa.
- expo-video cannot side-load subtitles, so `/playback`'s `textTracks` are
  unused. The phone's embed keeps the provider's control bar, captions included;
  only the TV and the web hide it and use `/subtitles`.
- `useLiveSession` plays Sports on phone and TV. Its links expire, so its query is
  never cached. "Go live" reloads the stream because not every broadcast reports
  its lag.

## Release

- A version bump in `package.json` on `main` runs `release-stream-mobile.yml`,
  which waits for the `stream-release` environment and publishes
  `stream-android-v<version>`, never "latest". Never rotate the
  `STREAM_ANDROID_*` key: Android refuses an update signed with another.
- Installed Android apps find that release through `GET /api/public/app/android`
  and install it themselves (`features/update`), so a bad release reaches every
  phone and TV.
- `ios/` and `android/` are generated (`bun run prebuild`), never committed.
  `bun run icons` redraws the assets, the website's icons included.
- Checks: the typecheck above, `bun test`, and `bunx expo export` for both
  platforms.
