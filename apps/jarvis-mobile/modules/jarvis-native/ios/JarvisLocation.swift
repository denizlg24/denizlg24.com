import CoreLocation
import Foundation
import MapKit
import UserNotifications

/// Where the phone is, and the place reminders. Region monitoring is the one
/// location API iOS relaunches a terminated app for, so the reminders are
/// native: the delegate posts the notification itself, with no JavaScript
/// running.
@MainActor
final class JarvisLocation: NSObject, CLLocationManagerDelegate {
  static let shared = JarvisLocation()
  private static let remindersKey = "jarvis.placeReminders"
  /// iOS monitors at most 20 regions per app.
  private static let regionLimit = 20

  struct PlaceReminder: Codable {
    var id: String
    var place: String
    var latitude: Double
    var longitude: Double
    var radius: Double
    var on: String
    var message: String
    var repeats: Bool
    var createdAt: String
  }

  private let manager = CLLocationManager()
  private var authWaiters: [CheckedContinuation<Void, Never>] = []
  private var locationWaiters: [UUID: CheckedContinuation<CLLocation?, Never>] = [:]

  override private init() {
    super.init()
    manager.delegate = self
    manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
  }

  /// At launch, so a region event that relaunched the app has a delegate to land on.
  func resume() {
    _ = manager
  }

  // MARK: Authorization

  nonisolated static func statusName(_ status: CLAuthorizationStatus) -> String {
    switch status {
    case .notDetermined: return "notDetermined"
    case .restricted, .denied: return "denied"
    case .authorizedWhenInUse: return "whenInUse"
    case .authorizedAlways: return "always"
    @unknown default: return "denied"
    }
  }

  nonisolated func status() -> String {
    Self.statusName(CLLocationManager().authorizationStatus)
  }

  /// Asks for the level when it is not held yet and answers with where that landed.
  /// Escalating from when-in-use to always shows iOS's one-time upgrade prompt, which
  /// does not always appear; the wait is bounded.
  func request(always: Bool) async -> String {
    let before = manager.authorizationStatus
    if before == .notDetermined {
      manager.requestWhenInUseAuthorization()
      await waitForAuthorization(seconds: 120)
    }
    if always, manager.authorizationStatus == .authorizedWhenInUse {
      manager.requestAlwaysAuthorization()
      await waitForAuthorization(seconds: 20)
    }
    return status()
  }

  private func waitForAuthorization(seconds: Double) async {
    await withCheckedContinuation { continuation in
      authWaiters.append(continuation)
      DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak self] in
        self?.flushAuthWaiters()
      }
    }
  }

  private func flushAuthWaiters() {
    let waiters = authWaiters
    authWaiters = []
    for waiter in waiters { waiter.resume() }
  }

  nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    MainActor.assumeIsolated {
      if manager.authorizationStatus != .notDetermined { flushAuthWaiters() }
    }
  }

  // MARK: Position

  private func isAllowed() -> Bool {
    let status = manager.authorizationStatus
    return status == .authorizedWhenInUse || status == .authorizedAlways
  }

  /// A fresh fix, or the last known one when none arrives in time. A timeout
  /// of zero never asks for a fix: the last known one, as the system holds it.
  func position(timeout: Double) async -> CLLocation? {
    guard isAllowed() else { return nil }
    if timeout <= 0 { return manager.location }
    let id = UUID()
    let fresh: CLLocation? = await withCheckedContinuation { continuation in
      locationWaiters[id] = continuation
      manager.requestLocation()
      DispatchQueue.main.asyncAfter(deadline: .now() + timeout) { [weak self] in
        self?.locationWaiters.removeValue(forKey: id)?.resume(returning: nil)
      }
    }
    return fresh ?? manager.location
  }

  private func flushLocationWaiters(_ location: CLLocation?) {
    let waiters = locationWaiters
    locationWaiters = [:]
    for waiter in waiters.values { waiter.resume(returning: location) }
  }

  nonisolated func locationManager(
    _ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]
  ) {
    MainActor.assumeIsolated { flushLocationWaiters(locations.last) }
  }

  nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
    MainActor.assumeIsolated { flushLocationWaiters(nil) }
  }

  nonisolated static func describe(_ placemark: CLPlacemark) -> String {
    let street = [placemark.thoroughfare, placemark.subThoroughfare]
      .compactMap { $0 }.joined(separator: " ")
    let parts = [
      placemark.areasOfInterest?.first,
      street.isEmpty ? nil : street,
      placemark.locality,
    ].compactMap { $0 }.filter { !$0.isEmpty }
    return parts.isEmpty ? (placemark.name ?? "") : parts.joined(separator: ", ")
  }

  func reverseGeocode(_ location: CLLocation) async -> String? {
    let marks = try? await CLGeocoder().reverseGeocodeLocation(location)
    return marks?.first.map { Self.describe($0) }
  }

  func currentRecord(timeout: Double) async -> [String: Any]? {
    guard let location = await position(timeout: timeout) else { return nil }
    var record: [String: Any] = [
      "latitude": location.coordinate.latitude,
      "longitude": location.coordinate.longitude,
      "accuracy": max(0, location.horizontalAccuracy),
    ]
    if let place = await reverseGeocode(location), !place.isEmpty { record["place"] = place }
    return record
  }

  /// A named place or address near the phone (or anywhere, without a fix).
  func geocode(_ query: String) async -> [String: Any]? {
    let request = MKLocalSearch.Request()
    request.naturalLanguageQuery = query
    if let near = manager.location {
      request.region = MKCoordinateRegion(
        center: near.coordinate, latitudinalMeters: 30_000, longitudinalMeters: 30_000)
    }
    if let item = try? await MKLocalSearch(request: request).start().mapItems.first {
      let coordinate = item.placemark.coordinate
      return [
        "latitude": coordinate.latitude,
        "longitude": coordinate.longitude,
        "name": item.name ?? query,
      ]
    }
    if let mark = try? await CLGeocoder().geocodeAddressString(query).first,
      let coordinate = mark.location?.coordinate
    {
      return [
        "latitude": coordinate.latitude,
        "longitude": coordinate.longitude,
        "name": Self.describe(mark),
      ]
    }
    return nil
  }

  // MARK: Place reminders

  private var reminders: [PlaceReminder] {
    get {
      guard let data = UserDefaults.standard.data(forKey: Self.remindersKey) else { return [] }
      return (try? JSONDecoder().decode([PlaceReminder].self, from: data)) ?? []
    }
    set {
      UserDefaults.standard.set(try? JSONEncoder().encode(newValue), forKey: Self.remindersKey)
    }
  }

  func addReminder(_ reminder: PlaceReminder) throws {
    guard CLLocationManager.isMonitoringAvailable(for: CLCircularRegion.self) else {
      throw JarvisNativeError.unavailable("This phone cannot monitor places.")
    }
    var current = reminders
    guard current.count < Self.regionLimit else {
      throw JarvisNativeError.invalid("Twenty place reminders is the most iOS watches at once.")
    }
    let radius = min(reminder.radius, manager.maximumRegionMonitoringDistance)
    let region = CLCircularRegion(
      center: CLLocationCoordinate2D(latitude: reminder.latitude, longitude: reminder.longitude),
      radius: radius, identifier: reminder.id)
    region.notifyOnEntry = reminder.on == "arrive"
    region.notifyOnExit = reminder.on == "leave"
    manager.startMonitoring(for: region)
    current.append(reminder)
    reminders = current
  }

  func listReminders() -> [PlaceReminder] {
    reminders
  }

  @discardableResult
  func removeReminder(id: String) -> Bool {
    var current = reminders
    guard current.contains(where: { $0.id == id }) else { return false }
    current.removeAll { $0.id == id }
    reminders = current
    for region in manager.monitoredRegions where region.identifier == id {
      manager.stopMonitoring(for: region)
    }
    return true
  }

  nonisolated func locationManager(_ manager: CLLocationManager, didEnterRegion region: CLRegion) {
    MainActor.assumeIsolated { triggered(region, event: "arrive") }
  }

  nonisolated func locationManager(_ manager: CLLocationManager, didExitRegion region: CLRegion) {
    MainActor.assumeIsolated { triggered(region, event: "leave") }
  }

  private func triggered(_ region: CLRegion, event: String) {
    guard let reminder = reminders.first(where: { $0.id == region.identifier }),
      reminder.on == event
    else { return }
    let content = UNMutableNotificationContent()
    content.title = reminder.message
    content.body = reminder.on == "arrive" ? "Arrived: \(reminder.place)" : "Left: \(reminder.place)"
    content.sound = .default
    content.interruptionLevel = .timeSensitive
    let request = UNNotificationRequest(
      identifier: "jarvis.geo.\(reminder.id)", content: content, trigger: nil)
    UNUserNotificationCenter.current().add(request)
    if !reminder.repeats { removeReminder(id: reminder.id) }
  }
}
