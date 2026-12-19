import SwiftUI
import WidgetKit

#if canImport(AlarmKit)
  import ActivityKit
  import AlarmKit

  /// AlarmKit's countdown on the Lock Screen and in the Dynamic Island. A
  /// timer without this presentation can be dismissed by the system early.
  @available(iOS 26.0, *)
  struct JarvisAlarmActivity: Widget {
    var body: some WidgetConfiguration {
      ActivityConfiguration(for: AlarmAttributes<JarvisAlarmMetadata>.self) { context in
        HStack {
          VStack(alignment: .leading, spacing: 2) {
            Text(label(context.attributes))
              .font(.system(size: 13, weight: .semibold))
              .foregroundStyle(.secondary)
            remaining(context.state)
              .font(.figure(34))
          }
          Spacer()
          Image(systemName: "timer")
            .font(.system(size: 22, weight: .semibold))
            .foregroundStyle(.orange)
        }
        .padding(16)
        .activityBackgroundTint(Color.themeBackground)
      } dynamicIsland: { context in
        DynamicIsland {
          DynamicIslandExpandedRegion(.leading) {
            Text(label(context.attributes)).font(.system(size: 13, weight: .semibold))
          }
          DynamicIslandExpandedRegion(.trailing) {
            remaining(context.state).font(.figure(17))
          }
        } compactLeading: {
          Image(systemName: "timer").foregroundStyle(.orange)
        } compactTrailing: {
          remaining(context.state).font(.figure(13)).frame(maxWidth: 52)
        } minimal: {
          Image(systemName: "timer").foregroundStyle(.orange)
        }
      }
    }

    private func label(_ attributes: AlarmAttributes<JarvisAlarmMetadata>) -> String {
      let text = attributes.metadata?.label ?? ""
      return text.isEmpty ? "Timer" : text
    }

    @ViewBuilder
    private func remaining(_ state: AlarmPresentationState) -> some View {
      switch state.mode {
      case .countdown(let countdown):
        Text(timerInterval: Date.now...countdown.fireDate, countsDown: true)
          .monospacedDigit()
      case .paused:
        Text("Paused")
      default:
        Text("Now")
      }
    }
  }
#endif

/// Control Center and Action Button: start talking to Jarvis.
struct AskJarvisControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "com.denizlg24.jarvis.ask") {
      ControlWidgetButton(action: AskJarvisIntent()) {
        Label("Ask Jarvis", systemImage: "waveform.circle")
      }
    }
    .displayName("Ask Jarvis")
  }
}
