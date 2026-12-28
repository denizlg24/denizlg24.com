# Home and Lock Screen widgets

`plugins/with-widgets.js` adds the Swift in `ios/` to the generated project.

- The extension is `MacrosWidgetExtension`, not `MacrosWidgets`: that is the Expo
  module's pod, and two Swift modules of one name collide in a build.
- It never calls the API. The app writes a `WidgetSnapshot` to the App Group
  through `modules/macros-widgets`. Change `src/features/widgets/snapshot.ts` and
  `ios/Snapshot.swift` together, and make new fields optional so older snapshots
  still decode.
- The widget turns the day over itself at midnight in the profile's timezone.
- `(app)/_layout.tsx` sets `initialRouteName: "(tabs)"` so a widget link opens its
  sheet over the tabs. Keep it.
- Home Screen quick actions are separate: a new one needs `app.config.ts` and
  `src/features/shell/quick-actions.tsx`.
- Widgets cannot be added to the simulator's Home Screen from a script. Render
  the views with `ImageRenderer` from a throwaway harness.
