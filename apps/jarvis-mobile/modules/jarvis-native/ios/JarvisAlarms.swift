import Foundation
import SwiftUI

#if canImport(AlarmKit)
  import AlarmKit
#endif

enum JarvisNativeError: LocalizedError {
  case unavailable(String)
  case denied(String)
  case invalid(String)
  case notFound(String)

  var errorDescription: String? {
    switch self {
    case .unavailable(let message), .denied(let message), .invalid(let message),
      .notFound(let message):
      return message
    }
  }
}

/// Alarms and timers through AlarmKit (iOS 26): they ring through silent mode
/// and Focus like the Clock app's. AlarmKit does not hand back a label, so
/// each one's label and kind are kept beside its id.
enum JarvisAlarms {
  private static let labelsKey = "jarvis.alarmLabels"

  private static var labels: [String: [String: String]] {
    get {
      UserDefaults.standard.dictionary(forKey: labelsKey) as? [String: [String: String]] ?? [:]
    }
    set { UserDefaults.standard.set(newValue, forKey: labelsKey) }
  }

  static func setAlarm(
    hour: Int, minute: Int, date: Date?, weekdays: [String], label: String
  ) async throws -> [String: Any] {
    #if canImport(AlarmKit)
      guard #available(iOS 26.0, *) else {
        throw JarvisNativeError.unavailable("Alarms need iOS 26.")
      }
      try await authorize()
      let schedule: Alarm.Schedule
      if let date {
        schedule = .fixed(date)
      } else {
        let days = weekdays.compactMap(weekday)
        schedule = .relative(
          Alarm.Schedule.Relative(
            time: .init(hour: hour, minute: minute),
            repeats: days.isEmpty ? .never : .weekly(days)))
      }
      let id = UUID()
      let attributes = AlarmAttributes<JarvisAlarmMetadata>(
        presentation: AlarmPresentation(alert: alert(label)),
        metadata: JarvisAlarmMetadata(label: label),
        tintColor: .orange)
      let configuration = AlarmManager.AlarmConfiguration<JarvisAlarmMetadata>.alarm(
        schedule: schedule, attributes: attributes)
      _ = try await AlarmManager.shared.schedule(id: id, configuration: configuration)
      remember(id, label: label, kind: "alarm", detail: describe(schedule))
      return ["id": id.uuidString, "label": label, "when": describe(schedule)]
    #else
      throw JarvisNativeError.unavailable("Alarms need iOS 26.")
    #endif
  }

  /// The wake-up's backup: rings if the bedside timer could not wake him, and
  /// its second button opens Jarvis to brief him.
  static func setWakeBackup(at date: Date, label: String) async throws -> [String: Any] {
    #if canImport(AlarmKit)
      guard #available(iOS 26.0, *) else {
        throw JarvisNativeError.unavailable("Alarms need iOS 26.")
      }
      try await authorize()
      let title = LocalizedStringResource(stringLiteral: label)
      let brief = AlarmButton(text: "Brief me", textColor: .white, systemImageName: "waveform")
      let presentation: AlarmPresentation.Alert
      if #available(iOS 26.1, *) {
        presentation = AlarmPresentation.Alert(
          title: title, secondaryButton: brief, secondaryButtonBehavior: .custom)
      } else {
        presentation = AlarmPresentation.Alert(
          title: title,
          stopButton: AlarmButton(text: "Stop", textColor: .white, systemImageName: "stop.fill"),
          secondaryButton: brief, secondaryButtonBehavior: .custom)
      }
      let id = UUID()
      let attributes = AlarmAttributes<JarvisAlarmMetadata>(
        presentation: AlarmPresentation(alert: presentation),
        metadata: JarvisAlarmMetadata(label: label),
        tintColor: .orange)
      let configuration = AlarmManager.AlarmConfiguration<JarvisAlarmMetadata>.alarm(
        schedule: .fixed(date), attributes: attributes, secondaryIntent: OpenBriefIntent())
      _ = try await AlarmManager.shared.schedule(id: id, configuration: configuration)
      let when = ISO8601DateFormatter().string(from: date)
      remember(id, label: label, kind: "alarm", detail: when)
      return ["id": id.uuidString, "when": when]
    #else
      throw JarvisNativeError.unavailable("Alarms need iOS 26.")
    #endif
  }

  static func startTimer(seconds: Double, label: String) async throws -> [String: Any] {
    #if canImport(AlarmKit)
      guard #available(iOS 26.0, *) else {
        throw JarvisNativeError.unavailable("Timers need iOS 26.")
      }
      try await authorize()
      let id = UUID()
      let attributes = AlarmAttributes<JarvisAlarmMetadata>(
        presentation: AlarmPresentation(
          alert: alert(label),
          countdown: AlarmPresentation.Countdown(title: LocalizedStringResource(stringLiteral: label))),
        metadata: JarvisAlarmMetadata(label: label),
        tintColor: .orange)
      let configuration = AlarmManager.AlarmConfiguration<JarvisAlarmMetadata>.timer(
        duration: seconds, attributes: attributes)
      _ = try await AlarmManager.shared.schedule(id: id, configuration: configuration)
      let ends = Date().addingTimeInterval(seconds)
      remember(id, label: label, kind: "timer", detail: ISO8601DateFormatter().string(from: ends))
      return ["id": id.uuidString, "label": label, "endsAt": ISO8601DateFormatter().string(from: ends)]
    #else
      throw JarvisNativeError.unavailable("Timers need iOS 26.")
    #endif
  }

  static func list() throws -> [[String: Any]] {
    #if canImport(AlarmKit)
      guard #available(iOS 26.0, *) else { return [] }
      let stored = labels
      let alarms = try AlarmManager.shared.alarms
      // Forget labels of alarms that no longer exist.
      let live = Set(alarms.map { $0.id.uuidString })
      labels = stored.filter { live.contains($0.key) }
      return alarms.map { alarm in
        let info = stored[alarm.id.uuidString] ?? [:]
        return [
          "id": alarm.id.uuidString,
          "label": info["label"] ?? "",
          "kind": info["kind"] ?? "alarm",
          "when": info["detail"] ?? "",
          "state": String(describing: alarm.state),
        ]
      }
    #else
      return []
    #endif
  }

  static func cancel(id: String) throws {
    #if canImport(AlarmKit)
      guard #available(iOS 26.0, *) else { return }
      guard let uuid = UUID(uuidString: id) else {
        throw JarvisNativeError.invalid("Not an alarm id: \(id)")
      }
      try AlarmManager.shared.cancel(id: uuid)
      var current = labels
      current[id] = nil
      labels = current
    #endif
  }

  private static func remember(_ id: UUID, label: String, kind: String, detail: String) {
    var current = labels
    current[id.uuidString] = ["label": label, "kind": kind, "detail": detail]
    labels = current
  }

  #if canImport(AlarmKit)
    @available(iOS 26.0, *)
    private static func authorize() async throws {
      switch AlarmManager.shared.authorizationState {
      case .authorized: return
      case .denied: throw JarvisNativeError.denied("Alarms are off for Jarvis in Settings.")
      default:
        let state = try await AlarmManager.shared.requestAuthorization()
        guard state == .authorized else {
          throw JarvisNativeError.denied("Alarm permission was not granted.")
        }
      }
    }

    @available(iOS 26.0, *)
    private static func alert(_ label: String) -> AlarmPresentation.Alert {
      let title = LocalizedStringResource(stringLiteral: label.isEmpty ? "Alarm" : label)
      if #available(iOS 26.1, *) {
        return AlarmPresentation.Alert(title: title)
      }
      return AlarmPresentation.Alert(
        title: title,
        stopButton: AlarmButton(text: "Stop", textColor: .white, systemImageName: "stop.fill"))
    }

    @available(iOS 26.0, *)
    private static func weekday(_ name: String) -> Locale.Weekday? {
      switch name.lowercased() {
      case "monday": return .monday
      case "tuesday": return .tuesday
      case "wednesday": return .wednesday
      case "thursday": return .thursday
      case "friday": return .friday
      case "saturday": return .saturday
      case "sunday": return .sunday
      default: return nil
      }
    }

    @available(iOS 26.0, *)
    private static func describe(_ schedule: Alarm.Schedule) -> String {
      switch schedule {
      case .fixed(let date):
        return ISO8601DateFormatter().string(from: date)
      case .relative(let relative):
        let time = String(format: "%02d:%02d", relative.time.hour, relative.time.minute)
        switch relative.repeats {
        case .weekly(let days):
          return "\(time) every \(days.map { "\($0)" }.joined(separator: ", "))"
        default:
          return time
        }
      @unknown default:
        return ""
      }
    }
  #endif
}
