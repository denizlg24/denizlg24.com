import AppIntents
import Foundation

/// The wake-up alarm's secondary button: opens Jarvis and has it brief him.
/// The app takes the link from `takePendingUrl` as it comes to the foreground.
public struct OpenBriefIntent: LiveActivityIntent {
  public static let title: LocalizedStringResource = "Brief Me"
  public static let isDiscoverable = false
  public static let openAppWhenRun = true

  public init() {}

  public func perform() async throws -> some IntentResult {
    UserDefaults.standard.set("jarvis://brief", forKey: "jarvis.pendingURL")
    return .result()
  }
}
