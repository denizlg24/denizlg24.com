import CoreLocation
import Foundation
import WeatherKit

/// Apple Weather for a named place or where the phone is. Figures are metric
/// unless the phone's measurement system is US. Apple requires its
/// attribution beside displayed weather; the result carries the legal URL and
/// the screen shows it.
enum JarvisWeather {
  static func forecast(place: String?, days: Int, lastKnownOnly: Bool = false) async throws -> [String: Any] {
    let (location, name) = try await resolve(place, lastKnownOnly: lastKnownOnly)
    let weather = try await WeatherService.shared.weather(for: location)
    let attribution = try? await WeatherService.shared.attribution
    let metric = Locale.current.measurementSystem != .us
    let temperature: (Measurement<UnitTemperature>) -> Int = {
      Int($0.converted(to: metric ? .celsius : .fahrenheit).value.rounded())
    }
    let speed: (Measurement<UnitSpeed>) -> Int = {
      Int($0.converted(to: metric ? .kilometersPerHour : .milesPerHour).value.rounded())
    }
    let iso = ISO8601DateFormatter()
    let current = weather.currentWeather
    let now = Date()

    let hourly = weather.hourlyForecast.forecast
      .filter { $0.date >= now }
      .prefix(12)
      .map { hour -> [String: Any] in
        [
          "time": iso.string(from: hour.date),
          "temperature": temperature(hour.temperature),
          "condition": hour.condition.description,
          "precipitationChance": Int((hour.precipitationChance * 100).rounded()),
        ]
      }
    let daily = weather.dailyForecast.forecast
      .prefix(max(1, min(days, 10)))
      .map { day -> [String: Any] in
        var entry: [String: Any] = [
          "date": iso.string(from: day.date),
          "high": temperature(day.highTemperature),
          "low": temperature(day.lowTemperature),
          "condition": day.condition.description,
          "precipitationChance": Int((day.precipitationChance * 100).rounded()),
        ]
        if let sunrise = day.sun.sunrise { entry["sunrise"] = iso.string(from: sunrise) }
        if let sunset = day.sun.sunset { entry["sunset"] = iso.string(from: sunset) }
        return entry
      }

    var result: [String: Any] = [
      "place": name,
      "units": metric ? "celsius, km/h" : "fahrenheit, mph",
      "current": [
        "temperature": temperature(current.temperature),
        "feelsLike": temperature(current.apparentTemperature),
        "condition": current.condition.description,
        "humidity": Int((current.humidity * 100).rounded()),
        "wind": speed(current.wind.speed),
        "uvIndex": current.uvIndex.value,
      ],
      "hourly": Array(hourly),
      "daily": Array(daily),
    ]
    if let alerts = weather.weatherAlerts, !alerts.isEmpty {
      result["alerts"] = alerts.map { ["summary": $0.summary, "severity": "\($0.severity)"] }
    }
    if let attribution { result["attribution"] = attribution.legalPageURL.absoluteString }
    return result
  }

  private static func resolve(_ place: String?, lastKnownOnly: Bool) async throws -> (CLLocation, String) {
    let geocoder = CLGeocoder()
    if let place, !place.isEmpty {
      guard let mark = try await geocoder.geocodeAddressString(place).first,
        let location = mark.location
      else { throw JarvisNativeError.notFound("No place called \(place).") }
      return (location, label(mark) ?? place)
    }
    let location = try await currentLocation(lastKnownOnly: lastKnownOnly)
    let mark = try? await geocoder.reverseGeocodeLocation(location).first
    return (location, mark.flatMap(label) ?? "Current location")
  }

  private static func label(_ mark: CLPlacemark) -> String? {
    [mark.locality ?? mark.name, mark.country].compactMap { $0 }.joined(separator: ", ")
  }

  /// One fix, asking for when-in-use access the first time; a cached fix
  /// under ten minutes old is good enough for weather.
  private static func currentLocation(lastKnownOnly: Bool) async throws -> CLLocation {
    let manager = await MainActor.run { CLLocationManager() }
    let status = await MainActor.run { manager.authorizationStatus }
    if status == .denied || status == .restricted {
      throw JarvisNativeError.denied("Location is off for Jarvis; name a place instead.")
    }
    if status == .notDetermined {
      throw JarvisNativeError.denied("Location is not allowed yet; name a place instead.")
    }
    let known = await MainActor.run { manager.location }
    if lastKnownOnly {
      guard let known else { throw JarvisNativeError.unavailable("No known location.") }
      return known
    }
    if let cached = known,
      Date().timeIntervalSince(cached.timestamp) < 600
    {
      return cached
    }
    let session = CLServiceSession(authorization: .whenInUse)
    defer { session.invalidate() }
    return try await withThrowingTaskGroup(of: CLLocation.self) { group in
      group.addTask {
        for try await update in CLLocationUpdate.liveUpdates() {
          if update.authorizationDenied {
            throw JarvisNativeError.denied("Location is off for Jarvis; name a place instead.")
          }
          if let location = update.location { return location }
        }
        throw JarvisNativeError.unavailable("No location fix.")
      }
      group.addTask {
        try await Task.sleep(for: .seconds(12))
        throw JarvisNativeError.unavailable("No location fix in time; name a place instead.")
      }
      let first = try await group.next()!
      group.cancelAll()
      return first
    }
  }
}
