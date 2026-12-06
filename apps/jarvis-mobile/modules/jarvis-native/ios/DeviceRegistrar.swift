import ActivityKit
import Foundation
import UIKit

/// Tells the server how to reach this phone's Live Activities: the
/// push-to-start token, and each running activity's update token. Sent whole
/// whenever any of them changes, so a missing activity reads as ended.
actor DeviceRegistrar {
  static let shared = DeviceRegistrar()

  private var observing = false
  private var startToken: String?
  private var activityTokens: [String: String] = [:]
  private var watched: Set<String> = []
  private var lastSent: [String: AnyHashable]?

  private static func hex(_ data: Data) -> String {
    data.map { String(format: "%02x", $0) }.joined()
  }

  func start() {
    guard !observing else { return }
    observing = true
    Task {
      for await data in Activity<ShiftAttributes>.pushToStartTokenUpdates {
        await self.setStartToken(Self.hex(data))
      }
    }
    Task {
      for await activity in Activity<ShiftAttributes>.activityUpdates {
        await self.watch(activity)
        // A push-to-start can race the phone's own start; settle on one.
        let snapshot = await HoursSync.current(maxAge: 0)
        await ShiftActivities.sync(snapshot)
      }
    }
    for activity in Activity<ShiftAttributes>.activities {
      watch(activity)
    }
  }

  private func watch(_ activity: Activity<ShiftAttributes>) {
    guard !watched.contains(activity.id) else { return }
    watched.insert(activity.id)
    let id = activity.id
    Task {
      for await data in activity.pushTokenUpdates {
        await self.setActivityToken(id, Self.hex(data))
      }
    }
    Task {
      for await state in activity.activityStateUpdates where state == .ended || state == .dismissed {
        await self.removeActivity(id)
      }
    }
  }

  private func setStartToken(_ token: String) async {
    startToken = token
    await send()
  }

  private func setActivityToken(_ id: String, _ token: String) async {
    activityTokens[id] = token
    await send()
  }

  private func removeActivity(_ id: String) async {
    activityTokens[id] = nil
    watched.remove(id)
    await send()
  }

  func send() async {
    guard SessionKeychain.read() != nil else { return }
    let environment =
      Bundle.main.object(forInfoDictionaryKey: "JarvisApsEnvironment") as? String ?? "development"
    let name = await MainActor.run { UIDevice.current.name }
    let activities = activityTokens.sorted { $0.key < $1.key }.map {
      ["activityId": $0.key, "token": $0.value]
    }
    var body: [String: AnyHashable] = [
      "app": "jarvis",
      "environment": environment,
      "name": String(name.prefix(80)),
      "liveActivityStartToken": startToken.map { AnyHashable($0) } ?? AnyHashable(NSNull()),
      "liveActivities": activities,
      "pushToken": AnyHashable(NSNull()),
    ]
    // The APNs token and notification toggles come from JavaScript
    // (`setPushRegistration`); one sender keeps the whole-body PUT from
    // clobbering either half.
    if let push = Self.pushRegistration() {
      if let token = push["pushToken"] as? String { body["pushToken"] = token }
      if let notifications = push["notifications"] as? [String: AnyHashable] {
        body["notifications"] = notifications
      }
    }
    guard body != lastSent else { return }
    do {
      _ = try await HoursAPI.request(
        "mobile/devices/\(JarvisShared.installationId)", method: "PUT", body: body)
      lastSent = body
    } catch {
      // The next token change, launch or sign-in sends it again.
    }
  }

  static let pushKey = "pushRegistration"

  static func pushRegistration() -> [String: Any]? {
    guard let raw = JarvisShared.defaults?.string(forKey: pushKey),
      let data = raw.data(using: .utf8)
    else { return nil }
    return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
  }

  func setPush(_ json: String?) async {
    JarvisShared.defaults?.set(json, forKey: Self.pushKey)
    await send()
  }

  func forget() async {
    lastSent = nil
    _ = try? await HoursAPI.request(
      "mobile/devices/\(JarvisShared.installationId)", method: "DELETE")
  }
}
