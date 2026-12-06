import AVFoundation
import Foundation
import UserNotifications

/// The wake-up. iOS cannot launch an app at a time, so while one is set the
/// app keeps itself alive with a silent looping buffer (the `audio`
/// background mode) and a wall-clock timer that survives the JavaScript
/// thread being suspended. At the time it plays the song, then tells
/// JavaScript to start the brief once the music has had its seconds.
///
/// All mutable state is confined to `queue`: public entry points hop onto it
/// synchronously, timers and async completions run on it.
///
/// The session is `playAndRecord`, not `playback`: the brief needs the
/// microphone, and iOS refuses to start recording from the background in a
/// session that was not already recording-capable.
final class JarvisBedside: NSObject {
  static let shared = JarvisBedside()
  private static let stateKey = "wakeup"

  struct Song: Codable {
    var query: String
    var kind: String?
  }

  struct Wake: Codable {
    var fireAt: String
    var song: Song?
    var musicSeconds: Int
    var alarmId: String?
    var backupAt: String?
    var firedAt: String?
  }

  var onBrief: (() -> Void)?
  private let queue = DispatchQueue(label: "jarvis.bedside")
  private var realtimeOwnsAudio = false
  /// Bumped by every teardown so an in-flight `fire` can tell it was cancelled.
  private var generation = 0
  private var wakeTimer: DispatchSourceTimer?
  private var briefTimer: DispatchSourceTimer?
  private var watchdog: DispatchSourceTimer?
  private var keepAlive: AVAudioPlayer?
  private var chime: AVAudioPlayer?

  override private init() {
    super.init()
    let center = NotificationCenter.default
    center.addObserver(
      self, selector: #selector(interrupted(_:)),
      name: AVAudioSession.interruptionNotification, object: nil)
    center.addObserver(
      self, selector: #selector(mediaServicesReset),
      name: AVAudioSession.mediaServicesWereResetNotification, object: nil)
  }

  // MARK: State

  static func stored() -> Wake? {
    guard let raw = JarvisShared.defaults?.string(forKey: stateKey),
      let data = raw.data(using: .utf8)
    else { return nil }
    return try? JSONDecoder().decode(Wake.self, from: data)
  }

  static func storedJson() -> String? {
    JarvisShared.defaults?.string(forKey: stateKey)
  }

  private func save(_ wake: Wake) {
    guard let data = try? JSONEncoder().encode(wake),
      let json = String(data: data, encoding: .utf8)
    else { return }
    JarvisShared.defaults?.set(json, forKey: Self.stateKey)
  }

  // MARK: Arming

  /// The realtime session owns the audio session while it runs.
  func setRealtimeActive(_ active: Bool) {
    queue.sync { realtimeOwnsAudio = active }
  }

  func arm(json: String) throws {
    guard let data = json.data(using: .utf8),
      let wake = try? JSONDecoder().decode(Wake.self, from: data),
      JarvisDates.parse(wake.fireAt) != nil
    else { throw JarvisNativeError.invalid("Not a wake-up.") }
    queue.sync {
      teardown()
      save(wake)
      begin(wake)
    }
  }

  /// Called at launch: a wake-up still in the future keeps the app alive again.
  func restore() {
    queue.sync {
      guard let wake = Self.stored(), wake.firedAt == nil,
        let at = JarvisDates.parse(wake.fireAt)
      else { return }
      if at.timeIntervalSinceNow < -600 {
        JarvisShared.defaults?.removeObject(forKey: Self.stateKey)
        return
      }
      begin(wake)
    }
  }

  /// Cancelled, or the brief is up: timers, music fallback and keep-alive stop.
  func clear() {
    queue.sync {
      teardown()
      JarvisShared.defaults?.removeObject(forKey: Self.stateKey)
    }
  }

  private func begin(_ wake: Wake) {
    startKeepAlive()
    startWatchdog()
    guard let at = JarvisDates.parse(wake.fireAt) else { return }
    let timer = DispatchSource.makeTimerSource(queue: queue)
    let seconds = max(0, at.timeIntervalSinceNow)
    timer.schedule(wallDeadline: .now() + seconds, leeway: .milliseconds(200))
    timer.setEventHandler { [weak self] in self?.fire() }
    wakeTimer = timer
    timer.resume()
  }

  private func teardown() {
    generation += 1
    wakeTimer?.cancel()
    wakeTimer = nil
    briefTimer?.cancel()
    briefTimer = nil
    watchdog?.cancel()
    watchdog = nil
    keepAlive?.stop()
    keepAlive = nil
    chime?.stop()
    chime = nil
  }

  // MARK: Firing

  private func fire() {
    guard var wake = Self.stored() else { return }
    wake.firedAt = ISO8601DateFormatter().string(from: Date())
    save(wake)
    let expected = generation
    Task {
      var started = false
      if let song = wake.song {
        do {
          _ = try await JarvisMusic.play(query: song.query, kind: song.kind, shuffle: false)
          started = true
        } catch {}
      }
      self.queue.async {
        guard self.generation == expected, Self.stored()?.firedAt != nil else { return }
        if !started { self.startChime() }
        self.scheduleBrief(after: wake.musicSeconds)
      }
    }
  }

  private func scheduleBrief(after seconds: Int) {
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(wallDeadline: .now() + .seconds(max(0, seconds)), leeway: .milliseconds(200))
    timer.setEventHandler { [weak self] in self?.onBrief?() }
    briefTimer = timer
    timer.resume()
  }

  // MARK: Audio

  /// The realtime session just handed the audio session back.
  func resumeAfterRealtime() {
    queue.sync {
      guard Self.stored() != nil else { return }
      startKeepAlive()
    }
  }

  /// The realtime session is about to take the audio session.
  func yieldToRealtime() {
    queue.sync {
      keepAlive?.stop()
      keepAlive = nil
    }
  }

  @discardableResult
  private func activateSession() -> Bool {
    let session = AVAudioSession.sharedInstance()
    do {
      try session.setCategory(
        .playAndRecord, mode: .default,
        options: [.mixWithOthers, .defaultToSpeaker, .allowBluetoothA2DP])
      try session.setActive(true)
      warnedAudio = false
      return true
    } catch {
      warnOnce("Bedside is off: the phone's audio was taken and could not be recovered.")
      return false
    }
  }

  // MARK: Warnings

  private var warnedAudio = false

  private func warnOnce(_ headline: String) {
    guard !warnedAudio, let wake = Self.stored(), wake.firedAt == nil else { return }
    warnedAudio = true
    post(headline, wake: wake)
  }

  /// The app is being terminated with a wake-up armed: tell him now, while he can still fix it.
  func warnTerminated() {
    queue.sync {
      guard let wake = Self.stored(), wake.firedAt == nil else { return }
      post("Bedside is off: Jarvis was closed.", wake: wake)
    }
  }

  private func post(_ headline: String, wake: Wake) {
    let content = UNMutableNotificationContent()
    content.title = headline
    if let at = JarvisDates.parse(wake.backupAt) {
      let time = DateFormatter.localizedString(from: at, dateStyle: .none, timeStyle: .short)
      content.body = "Backup alarm at \(time). Reopen Jarvis to re-arm."
    } else {
      content.body = "Reopen Jarvis to re-arm the wake-up."
    }
    content.sound = .default
    content.interruptionLevel = .timeSensitive
    UNUserNotificationCenter.current().add(
      UNNotificationRequest(identifier: "jarvis.bedside.off", content: content, trigger: nil))
  }

  private func startKeepAlive() {
    guard !realtimeOwnsAudio else { return }
    activateSession()
    if keepAlive == nil {
      keepAlive = try? AVAudioPlayer(data: Self.silence)
      keepAlive?.numberOfLoops = -1
    }
    if keepAlive?.isPlaying != true { keepAlive?.play() }
  }

  private func startChime() {
    guard !realtimeOwnsAudio else { return }
    activateSession()
    if chime == nil {
      chime = try? AVAudioPlayer(data: Self.chimeLoop)
      chime?.numberOfLoops = -1
    }
    chime?.play()
  }

  private func startWatchdog() {
    watchdog?.cancel()
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + 20, repeating: 20)
    timer.setEventHandler { [weak self] in
      guard let self, !self.realtimeOwnsAudio else { return }
      if self.keepAlive?.isPlaying != true { self.startKeepAlive() }
    }
    watchdog = timer
    timer.resume()
  }

  @objc private func interrupted(_ note: Notification) {
    guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
      AVAudioSession.InterruptionType(rawValue: raw) == .ended,
      Self.stored() != nil
    else { return }
    queue.async { self.startKeepAlive() }
  }

  @objc private func mediaServicesReset() {
    guard Self.stored() != nil else { return }
    queue.async {
      self.keepAlive = nil
      self.chime = nil
      self.startKeepAlive()
    }
  }

  // MARK: Generated audio

  private static func wav(_ samples: [Int16], rate: Int) -> Data {
    var data = Data()
    func append<T: FixedWidthInteger>(_ value: T) {
      withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: $0) }
    }
    let bytes = samples.count * 2
    data.append(contentsOf: Array("RIFF".utf8))
    append(UInt32(36 + bytes))
    data.append(contentsOf: Array("WAVEfmt ".utf8))
    append(UInt32(16))
    append(UInt16(1))
    append(UInt16(1))
    append(UInt32(rate))
    append(UInt32(rate * 2))
    append(UInt16(2))
    append(UInt16(16))
    data.append(contentsOf: Array("data".utf8))
    append(UInt32(bytes))
    for sample in samples { append(sample) }
    return data
  }

  private static let silence = wav([Int16](repeating: 0, count: 8_000), rate: 8_000)

  /// A rising three-note chime with a pause, looped; the fallback when the song cannot play.
  private static let chimeLoop: Data = {
    let rate = 22_050
    var samples = [Int16](repeating: 0, count: rate * 4)
    let notes: [(start: Double, hz: Double)] = [(0, 523.25), (0.45, 659.25), (0.9, 783.99)]
    for note in notes {
      let begin = Int(note.start * Double(rate))
      let length = Int(1.6 * Double(rate))
      for i in 0..<length where begin + i < samples.count {
        let t = Double(i) / Double(rate)
        let envelope = exp(-2.4 * t) * min(1, t * 80)
        let value = sin(2 * .pi * note.hz * t) * envelope * 0.35
        let mixed = Int(samples[begin + i]) + Int(value * Double(Int16.max))
        samples[begin + i] = Int16(max(Int(Int16.min), min(Int(Int16.max), mixed)))
      }
    }
    return wav(samples, rate: rate)
  }()
}
