import AppIntents
import Foundation

/// Opens Jarvis listening: Siri, Shortcuts, the Action Button, Control Center.
/// The app takes the link from `takePendingUrl` as it comes to the foreground.
struct AskJarvisIntent: AppIntent {
  static let title: LocalizedStringResource = "Ask Jarvis"
  static let description = IntentDescription("Start a voice conversation with Jarvis.")
  static let openAppWhenRun = true

  func perform() async throws -> some IntentResult {
    UserDefaults.standard.set("jarvis://listen", forKey: "jarvis.pendingURL")
    return .result()
  }
}
