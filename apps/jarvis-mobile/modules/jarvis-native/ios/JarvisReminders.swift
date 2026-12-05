import EventKit
import Foundation

/// Apple Reminders through EventKit, so what Jarvis adds is in the Reminders
/// app, synced through iCloud and alerting on every device.
enum JarvisReminders {
  private static let store = EKEventStore()

  private static func authorize() async throws {
    let status = EKEventStore.authorizationStatus(for: .reminder)
    if status == .fullAccess { return }
    if status == .denied || status == .restricted {
      throw JarvisNativeError.denied("Reminders access is off for Jarvis in Settings.")
    }
    guard try await store.requestFullAccessToReminders() else {
      throw JarvisNativeError.denied("Reminders access was not granted.")
    }
  }

  private static func list(named name: String?) throws -> EKCalendar {
    if let name, !name.isEmpty {
      let match = store.calendars(for: .reminder).first {
        $0.title.compare(name, options: [.caseInsensitive, .diacriticInsensitive]) == .orderedSame
      }
      guard let match else { throw JarvisNativeError.notFound("No Reminders list named \(name).") }
      return match
    }
    guard let fallback = store.defaultCalendarForNewReminders() else {
      throw JarvisNativeError.unavailable("There is no default Reminders list.")
    }
    return fallback
  }

  static func add(
    title: String, notes: String?, due: Date?, listName: String?, priority: String?
  ) async throws -> [String: Any] {
    try await authorize()
    let reminder = EKReminder(eventStore: store)
    reminder.title = title
    reminder.notes = notes
    reminder.calendar = try list(named: listName)
    if let due {
      reminder.dueDateComponents = Calendar.current.dateComponents(
        [.year, .month, .day, .hour, .minute], from: due)
      reminder.addAlarm(EKAlarm(absoluteDate: due))
    }
    switch priority {
    case "high": reminder.priority = 1
    case "medium": reminder.priority = 5
    case "low": reminder.priority = 9
    default: reminder.priority = 0
    }
    try store.save(reminder, commit: true)
    return serialize(reminder)
  }

  static func open(listName: String?, limit: Int) async throws -> [[String: Any]] {
    try await authorize()
    let calendars = listName.map { name in (try? list(named: name)).map { [$0] } ?? [] } ?? nil
    let predicate = store.predicateForIncompleteReminders(
      withDueDateStarting: nil, ending: nil, calendars: calendars)
    let reminders: [EKReminder] = await withCheckedContinuation { continuation in
      store.fetchReminders(matching: predicate) { continuation.resume(returning: $0 ?? []) }
    }
    return
      reminders
      .sorted { lhs, rhs in
        let left = lhs.dueDateComponents?.date ?? .distantFuture
        let right = rhs.dueDateComponents?.date ?? .distantFuture
        return left < right
      }
      .prefix(limit)
      .map(serialize)
  }

  static func complete(id: String) async throws -> [String: Any] {
    try await authorize()
    guard let reminder = store.calendarItem(withIdentifier: id) as? EKReminder else {
      throw JarvisNativeError.notFound("No reminder with id \(id).")
    }
    reminder.isCompleted = true
    try store.save(reminder, commit: true)
    return serialize(reminder)
  }

  private static func serialize(_ reminder: EKReminder) -> [String: Any] {
    var result: [String: Any] = [
      "id": reminder.calendarItemIdentifier,
      "title": reminder.title ?? "",
      "list": reminder.calendar?.title ?? "",
      "completed": reminder.isCompleted,
    ]
    if let due = reminder.dueDateComponents?.date {
      result["due"] = ISO8601DateFormatter().string(from: due)
    }
    return result
  }
}
