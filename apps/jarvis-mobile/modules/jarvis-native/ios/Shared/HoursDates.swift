import Foundation

public enum HoursDates {
  private static let fractional: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter
  }()

  private static let whole: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime]
    return formatter
  }()

  private static let dayFormatter: DateFormatter = {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.dateFormat = "yyyy-MM-dd"
    return formatter
  }()

  /// A `yyyy-MM-dd` day at local midnight.
  public static func day(_ value: String) -> Date? {
    dayFormatter.date(from: value)
  }

  public static func parse(_ value: String?) -> Date? {
    guard let value else { return nil }
    return fractional.date(from: value) ?? whole.date(from: value)
  }

  /// `h:mm`, the way the app and a timesheet read.
  public static func minutes(_ total: Int) -> String {
    let value = max(0, total)
    return "\(value / 60):" + String(format: "%02d", value % 60)
  }
}
