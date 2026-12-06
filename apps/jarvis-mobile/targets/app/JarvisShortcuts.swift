import AppIntents

/// Siri phrases and the Shortcuts / Spotlight entries. App target only: one
/// provider per app.
struct JarvisShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: AskJarvisIntent(),
      phrases: ["Ask \(.applicationName)", "Talk to \(.applicationName)", "Hey \(.applicationName)"],
      shortTitle: "Ask Jarvis",
      systemImageName: "waveform.circle")
    AppShortcut(
      intent: TodayAgendaIntent(),
      phrases: ["What's on today in \(.applicationName)", "\(.applicationName) agenda"],
      shortTitle: "Today's Agenda",
      systemImageName: "calendar")
    AppShortcut(
      intent: AddNoteIntent(),
      phrases: ["Add a note in \(.applicationName)", "Save a note to \(.applicationName)"],
      shortTitle: "Add Note",
      systemImageName: "note.text.badge.plus")
    AppShortcut(
      intent: AddBoardTodoIntent(),
      phrases: ["Add a todo in \(.applicationName)", "Add to my board in \(.applicationName)"],
      shortTitle: "Add Board Todo",
      systemImageName: "checklist")
    AppShortcut(
      intent: OpenTriageIntent(),
      phrases: ["Open triage in \(.applicationName)"],
      shortTitle: "Open Triage",
      systemImageName: "tray")
    AppShortcut(
      intent: ToggleShiftIntent(),
      phrases: ["Toggle my shift in \(.applicationName)", "Clock in or out with \(.applicationName)"],
      shortTitle: "Toggle Shift",
      systemImageName: "clock.badge")
    AppShortcut(
      intent: HoursTodayIntent(),
      phrases: ["How long have I worked in \(.applicationName)"],
      shortTitle: "Hours Today",
      systemImageName: "chart.bar")
  }
}
