import AVFoundation
import ActivityKit
import ExpoModulesCore
import UIKit
import WidgetKit

public class JarvisNativeModule: Module {
  private var realtime: JarvisRealtime?

  public func definition() -> ModuleDefinition {
    Name("JarvisNative")

    Events(
      "onRealtimeEvent", "onRealtimeState", "onRealtimeLevels", "onWakeBrief")

    OnCreate {
      JarvisBedside.shared.onBrief = { [weak self] in
        let payload: [String: Any] = [:]
        self?.sendEvent("onWakeBrief", payload)
      }
    }

    // MARK: Session and settings

    /// The session JSON `@repo/native-auth` persists, kept in the App Group's
    /// keychain so widgets, intents and the Share extension call the API too.
    Function("getSession") { () -> String? in
      SessionKeychain.readRaw()
    }

    Function("setSession") { (json: String?) in
      SessionKeychain.writeRaw(json)
    }

    Function("installationId") { () -> String in
      JarvisShared.installationId
    }

    /// Dashboard notification toggles and lead times, a JSON blob in the App Group.
    Function("getSettings") { () -> String? in
      JarvisShared.defaults?.string(forKey: "settings")
    }

    Function("setSettings") { (json: String) in
      JarvisShared.defaults?.set(json, forKey: "settings")
    }

    /// Hours reminder preferences, kept apart from the dashboard's.
    Function("getHoursSettings") { () -> String? in
      JarvisShared.defaults?.string(forKey: "hoursSettings")
    }

    Function("setHoursSettings") { (json: String) in
      JarvisShared.defaults?.set(json, forKey: "hoursSettings")
    }

    // MARK: Widgets, Spotlight, links

    Function("setToday") { (json: String) in
      guard let data = json.data(using: .utf8) else { return }
      SnapshotStore.save(.today, data)
      SnapshotStore.reloadWidgets()
    }

    Function("setWatchlist") { (json: String) in
      guard let data = json.data(using: .utf8) else { return }
      SnapshotStore.save(.watchlist, data)
      SnapshotStore.reloadWidgets()
    }

    /// A Spotlight result or intent link opened since the last call, once.
    Function("takePendingUrl") { () -> String? in
      let link = UserDefaults.standard.string(forKey: JarvisAppDelegate.pendingKey)
      UserDefaults.standard.removeObject(forKey: JarvisAppDelegate.pendingKey)
      return link
    }

    AsyncFunction("indexSpotlight") { (domain: String, itemsJson: String) in
      try await Spotlight.replace(domain: domain, json: itemsJson)
    }

    // MARK: Hours

    Function("activitiesEnabled") { () -> Bool in
      ActivityAuthorizationInfo().areActivitiesEnabled
    }

    /// A fresh `/hours` payload: kept for every process, and the Live
    /// Activity, widgets and controls brought in line with it.
    AsyncFunction("setOverview") { (json: String) in
      guard let data = json.data(using: .utf8),
        let overview = try? JSONDecoder().decode(Overview.self, from: data)
      else { return }
      let now = Date()
      OverviewStore.save(data, at: now)
      await HoursSync.apply(overview.snapshot(at: now))
    }

    // MARK: Device registration

    /// `{ pushToken, notifications }` from JavaScript; sent with the Live
    /// Activity tokens in one registration.
    AsyncFunction("setPushRegistration") { (json: String?) in
      await DeviceRegistrar.shared.setPush(json)
    }

    AsyncFunction("registerDevice") {
      await DeviceRegistrar.shared.start()
      await DeviceRegistrar.shared.send()
    }

    /// Before signing out, while the session can still call the API.
    AsyncFunction("forgetDevice") {
      await DeviceRegistrar.shared.forget()
    }

    /// Signed out: nothing on the Lock Screen, Home Screen or in Spotlight stays behind.
    AsyncFunction("clear") {
      SnapshotStore.clear()
      OverviewStore.clear()
      JarvisShared.defaults?.removeObject(forKey: DeviceRegistrar.pushKey)
      await HoursSync.apply(.signedOut)
      SnapshotStore.reloadWidgets()
      await Spotlight.clear()
    }

    // MARK: Realtime voice

    AsyncFunction("requestMicrophone") { () -> Bool in
      await AVAudioApplication.requestRecordPermission()
    }

    AsyncFunction("realtimeStart") { (url: String, secret: String) in
      guard let endpoint = URL(string: url) else {
        throw JarvisNativeError.invalid("Not a realtime URL")
      }
      let previous = self.realtime
      self.realtime = nil
      previous?.stop(reason: "replaced")
      let session = JarvisRealtime()
      session.onEvent = { [weak self, weak session] json in
        guard let self, let session, self.realtime === session else { return }
        self.sendEvent("onRealtimeEvent", ["json": json])
      }
      session.onState = { [weak self, weak session] state, message in
        // A replaced or stopped socket's late close must not touch the new one.
        guard let self, let session, self.realtime === session else { return }
        if state == .closed || state == .failed || state == .unavailable {
          JarvisBedside.shared.setRealtimeActive(false)
          JarvisBedside.shared.resumeAfterRealtime()
        }
        self.sendEvent("onRealtimeState", ["state": state.rawValue, "message": message ?? ""])
      }
      session.onLevels = { [weak self] input, output in
        self?.sendEvent("onRealtimeLevels", ["input": input, "output": output])
      }
      self.realtime = session
      JarvisBedside.shared.setRealtimeActive(true)
      JarvisBedside.shared.yieldToRealtime()
      do {
        try await MainActor.run { try session.start(url: endpoint, secret: secret) }
      } catch {
        self.realtime = nil
        JarvisBedside.shared.setRealtimeActive(false)
        JarvisBedside.shared.resumeAfterRealtime()
        throw error
      }
    }

    Function("realtimeSend") { (json: String) in
      self.realtime?.send(json: json)
    }

    Function("realtimeMute") { (muted: Bool) in
      self.realtime?.setMuted(muted)
    }

    Function("realtimeStop") {
      self.realtime?.stop(reason: nil)
      self.realtime = nil
      JarvisBedside.shared.setRealtimeActive(false)
      JarvisBedside.shared.resumeAfterRealtime()
    }

    // MARK: Wake-up

    /// A `{ fireAt, song?, musicSeconds, alarmId? }` wake-up as JSON: stored,
    /// and the app keeps itself alive until it fires.
    Function("bedsideArm") { (json: String) in
      try JarvisBedside.shared.arm(json: json)
    }

    Function("bedsideState") { () -> String? in
      JarvisBedside.storedJson()
    }

    Function("bedsideClear") {
      JarvisBedside.shared.clear()
    }

    AsyncFunction("setWakeBackup") { (dateIso: String, label: String) -> [String: Any] in
      guard let date = JarvisDates.parse(dateIso) else {
        throw JarvisNativeError.invalid("Not a date: \(dateIso)")
      }
      return try await JarvisAlarms.setWakeBackup(at: date, label: label)
    }

    // MARK: Location

    Function("locationStatus") { () -> String in
      JarvisLocation.shared.status()
    }

    AsyncFunction("requestLocation") { (always: Bool) -> String in
      await JarvisLocation.shared.request(always: always)
    }

    /// Null without permission or a fix; never prompts.
    AsyncFunction("currentLocation") { (timeoutMs: Int) -> [String: Any]? in
      await JarvisLocation.shared.currentRecord(timeout: Double(timeoutMs) / 1000)
    }

    AsyncFunction("geocodePlace") { (query: String) -> [String: Any]? in
      await JarvisLocation.shared.geocode(query)
    }

    AsyncFunction("addPlaceReminder") { (json: String) in
      guard let data = json.data(using: .utf8),
        let reminder = try? JSONDecoder().decode(JarvisLocation.PlaceReminder.self, from: data)
      else { throw JarvisNativeError.invalid("Not a place reminder.") }
      try await JarvisLocation.shared.addReminder(reminder)
    }

    AsyncFunction("listPlaceReminders") { () -> String in
      let data = (try? JSONEncoder().encode(await JarvisLocation.shared.listReminders())) ?? Data()
      return String(data: data, encoding: .utf8) ?? "[]"
    }

    AsyncFunction("cancelPlaceReminder") { (id: String) -> Bool in
      await JarvisLocation.shared.removeReminder(id: id)
    }

    // MARK: Device tools

    AsyncFunction("setAlarm") {
      (hour: Int, minute: Int, dateIso: String?, weekdays: [String], label: String) -> [String: Any] in
      let date = dateIso.flatMap { JarvisDates.parse($0) }
      return try await JarvisAlarms.setAlarm(
        hour: hour, minute: minute, date: date, weekdays: weekdays, label: label)
    }

    AsyncFunction("startTimer") { (seconds: Double, label: String) -> [String: Any] in
      try await JarvisAlarms.startTimer(seconds: seconds, label: label)
    }

    Function("listAlarms") { () -> [[String: Any]] in
      try JarvisAlarms.list()
    }

    Function("cancelAlarm") { (id: String) in
      try JarvisAlarms.cancel(id: id)
    }

    AsyncFunction("addReminder") {
      (title: String, notes: String?, dueIso: String?, list: String?, priority: String?)
        -> [String: Any] in
      try await JarvisReminders.add(
        title: title, notes: notes, due: dueIso.flatMap { JarvisDates.parse($0) },
        listName: list, priority: priority)
    }

    AsyncFunction("listReminders") { (list: String?, limit: Int) -> [[String: Any]] in
      try await JarvisReminders.open(listName: list, limit: limit)
    }

    AsyncFunction("completeReminder") { (id: String) -> [String: Any] in
      try await JarvisReminders.complete(id: id)
    }

    AsyncFunction("playMusic") { (query: String, kind: String?, shuffle: Bool) -> [String: Any] in
      try await JarvisMusic.play(query: query, kind: kind, shuffle: shuffle)
    }

    AsyncFunction("musicControl") { (action: String) -> [String: Any] in
      try await JarvisMusic.control(action)
    }

    AsyncFunction("weather") { (place: String?, days: Int, lastKnownOnly: Bool?) -> [String: Any] in
      try await JarvisWeather.forecast(
        place: place, days: days, lastKnownOnly: lastKnownOnly ?? false)
    }

    AsyncFunction("deviceStatus") { () -> [String: Any] in
      await MainActor.run {
        let device = UIDevice.current
        device.isBatteryMonitoringEnabled = true
        let state: String
        switch device.batteryState {
        case .charging: state = "charging"
        case .full: state = "full"
        case .unplugged: state = "unplugged"
        default: state = "unknown"
        }
        return [
          "battery": device.batteryLevel < 0 ? -1 : Int((device.batteryLevel * 100).rounded()),
          "batteryState": state,
          "lowPowerMode": ProcessInfo.processInfo.isLowPowerModeEnabled,
          "music": JarvisMusic.nowPlaying(),
        ]
      }
    }
  }
}
