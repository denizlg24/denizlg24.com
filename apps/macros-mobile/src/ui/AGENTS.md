# UI rules for the Macros app

These hold for every screen, not only the files here.

## Look and feedback

- Editorial and monochrome: typography and hairlines (`Section`), no cards,
  boxes or chunky bars. The macro hues (`macroColors`) are the only colour.
  Figures use `Text figure`.
- Chrome uses the platform colours in `theme.ts`; SVG needs concrete values from
  `useResolvedColors()`.
- No toasts: one would cover the row just touched. Success is a `Flash` where it
  happened plus a haptic; errors are an `InlineNotice` in the surface that raised
  them, where it cannot scroll away. Destructive actions undo in place where
  practical.
- `Screen`, `SwipeRow` and `useDeferredCommit` fire their own haptics; do not
  repeat them at call sites.
- Anything loaded at runtime holds its final size with a `Skeleton`.
- No fixed heights on text containers (Dynamic Type). Icon-only buttons need an
  `accessibilityLabel`.

## Navigation and sheets

- A tab's root hides the native bar (`tabRootOptions`) and draws `PageHeader`.
  Pushed pages keep the native header. A bottom `Stack.Toolbar` does not render
  under a hidden bar, so a root's modes put their actions in `PageHeader`.
- Short tasks are sheets, full forms are `formModal`, cameras are `cameraModal`
  (`features/shell/routes.ts`). Register a modal in its feature's `routes.ts`:
  the presentation must be known before the push.
- Every sheet sets `contentStyle.backgroundColor`, or the strip under the bottom
  safe area shows through.
- A formSheet with a ScrollView takes at most two subviews: the ScrollView and
  one sibling with `collapsable={false}`. A flattened header lands under the
  scroll content, which swallows its taps; put it inside the ScrollView with
  `stickyHeaderIndices`.
- `installNavigationGuard` drops a second navigation within 400 ms and `Button` a
  repeat press within 600 ms. A handler that writes without a `Button` (a toolbar
  Save) wraps itself in `useSinglePress`. The row "+" that stages food is the one
  deliberate exception.

## Icons

- Icons are Lucide: add a name to `icons.ts`, then use `<Icon name>`. Native
  chrome takes images: add the name to `scripts/render-glyphs.ts`, run
  `bun scripts/render-glyphs.ts`, and pass `glyphs.<name>` with
  `iconRenderingMode="template"`, or the bar draws it black.
- Only `Link.MenuAction` and `@expo/ui` menus use SF Symbols; they accept nothing
  else.

## Android

A diverging component gets a `name.android.tsx` typed against `name.tsx`; leave
the iOS path as it is. Android fails silently on most of these:

- Import date pickers, segmented controls, sliders and steppers from `@/ui`, never
  `@expo/ui`: Android's date picker opens on mount and Compose controls take the
  wallpaper's colours.
- Use `toolbarText({...})` for text-only toolbar buttons, or Save and Cancel
  vanish. It is a call because the toolbar reads its children's element types.
  Screens with a bottom toolbar pad by `useBottomToolbarInset()`.
- Use `showActionSheet`, `confirmDestructive` and `promptText`
  (`features/more/shared`), not `ActionSheetIOS` or `Alert.prompt`. `Link.Menu`
  is iOS only, so add an `onLongPress`.
- iOS `PlatformColor` names throw. A new colour needs an entry in `theme.ts` and
  in `plugins/with-android-colors.js`.
- The window does not shrink for the keyboard and `keyboardWill*` never fires.
  Use `Screen` with `automaticallyAdjustKeyboardInsets`, or
  `useAndroidKeyboardHeight`.
- `@expo/ui/swift-ui` has no Android side.
