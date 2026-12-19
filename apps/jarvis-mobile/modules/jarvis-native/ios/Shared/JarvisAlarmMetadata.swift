#if canImport(AlarmKit)
  import AlarmKit

  /// Carried by every alarm and timer Jarvis schedules, so the widget
  /// extension's countdown Live Activity can show what it is for.
  @available(iOS 26.0, *)
  public struct JarvisAlarmMetadata: AlarmMetadata {
    public var label: String

    public init(label: String) {
      self.label = label
    }
  }
#endif
