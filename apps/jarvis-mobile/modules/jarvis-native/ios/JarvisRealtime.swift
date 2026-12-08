import AVFoundation
import Foundation

/// One realtime voice session: the socket to the model and the audio engine
/// around it. Audio never crosses into JavaScript — microphone frames go
/// straight to the socket and audio deltas straight to the player; JS gets
/// every other server event as JSON and drives tools and the transcript.
///
/// Barge-in is handled here because only here is it known how much of the
/// reply was actually heard: on `speech_started` playback stops and the
/// assistant item is truncated at the last buffer the speaker played.
final class JarvisRealtime: NSObject, URLSessionWebSocketDelegate {
  enum State: String {
    /// `unavailable`: the phone itself cannot hold a session (no microphone audio);
    /// reconnecting would only repeat it.
    case connecting, open, closed, failed, unavailable
  }

  static let sampleRate: Double = 24_000

  var onEvent: ((String) -> Void)?
  var onState: ((State, String?) -> Void)?
  var onLevels: ((Float, Float) -> Void)?

  private let queue = DispatchQueue(label: "com.denizlg24.jarvis.realtime")
  private var session: URLSession?
  private var socket: URLSessionWebSocketTask?
  private var pingTimer: DispatchSourceTimer?
  private var levelTimer: DispatchSourceTimer?

  private let engine = AVAudioEngine()
  private let player = AVAudioPlayerNode()
  private let wireFormat = AVAudioFormat(
    commonFormat: .pcmFormatInt16, sampleRate: sampleRate, channels: 1, interleaved: true)!
  private let playFormat = AVAudioFormat(
    commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false)!
  private var converter: AVAudioConverter?

  /// Buffers the microphone tap delivered; the watchdog restarts the engine when it stalls.
  private var tapBuffers = 0
  private var watchedTapBuffers = 0
  private var silentSeconds = 0
  private var micRestarts = 0
  private var micWatchdog: DispatchSourceTimer?
  private var configurationObserver: NSObjectProtocol?

  private var muted = false
  private var running = false
  /// The server said `session.created`; microphone audio waits for it.
  private var opened = false
  /// Bumped on every flush so callbacks from dropped buffers are ignored.
  private var generation = 0
  private var playingItem: String?
  private var playedFrames: [String: Int] = [:]
  private var pendingBuffers = 0
  private var inputLevel: Float = 0
  private var outputLevel: Float = 0

  // MARK: Lifecycle

  func start(url: URL, secret: String) throws {
    try configureAudioSession()
    try startEngine()

    var request = URLRequest(url: url)
    // Header only: OpenAI refuses a socket that also carries the key as a
    // subprotocol ("send only one of protocol api key and Authorization").
    request.setValue("Bearer \(secret)", forHTTPHeaderField: "Authorization")
    let session = URLSession(configuration: .default, delegate: self, delegateQueue: nil)
    let task = session.webSocketTask(with: request)
    task.maximumMessageSize = 16 * 1024 * 1024
    queue.sync {
      self.session = session
      self.socket = task
      self.running = true
      self.generation += 1
      self.playedFrames = [:]
      self.playingItem = nil
      self.tapBuffers = 0
      self.watchedTapBuffers = 0
      self.silentSeconds = 0
      self.micRestarts = 0
    }
    onState?(.connecting, nil)
    task.resume()
    receive(on: task)
    startTimers()
  }

  func stop(reason: String? = nil) {
    guard claimShutdown() else { return }
    tearDown()
    onState?(.closed, reason)
  }

  /// True for exactly one caller: whoever ends a running session reports it.
  private func claimShutdown() -> Bool {
    queue.sync {
      let was = running
      running = false
      opened = false
      generation += 1
      return was
    }
  }

  private func tearDown() {
    pingTimer?.cancel()
    pingTimer = nil
    levelTimer?.cancel()
    levelTimer = nil
    micWatchdog?.cancel()
    micWatchdog = nil
    if let configurationObserver {
      NotificationCenter.default.removeObserver(configurationObserver)
      self.configurationObserver = nil
    }
    socket?.cancel(with: .normalClosure, reason: nil)
    socket = nil
    session?.invalidateAndCancel()
    session = nil
    engine.inputNode.removeTap(onBus: 0)
    player.stop()
    engine.stop()
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    NotificationCenter.default.removeObserver(self)
  }

  func setMuted(_ value: Bool) {
    queue.sync { muted = value }
  }

  /// A client event from JavaScript (session.update, tool output, response.create…).
  func send(json: String) {
    socket?.send(.string(json)) { [weak self] error in
      if let error { self?.fail("send: \(error.localizedDescription)") }
    }
  }

  // MARK: Audio

  private func configureAudioSession() throws {
    let audio = AVAudioSession.sharedInstance()
    // duckOthers keeps the Music app going under the conversation instead of
    // stopping it, which is what "play something and keep talking" needs.
    try audio.setCategory(
      .playAndRecord, mode: .voiceChat,
      options: [.defaultToSpeaker, .allowBluetoothHFP, .duckOthers])
    try audio.setPreferredSampleRate(48_000)
    try audio.setPreferredIOBufferDuration(0.02)
    try audio.setActive(true)
    NotificationCenter.default.addObserver(
      self, selector: #selector(interrupted(_:)),
      name: AVAudioSession.interruptionNotification, object: audio)
  }

  @objc private func interrupted(_ note: Notification) {
    guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
      AVAudioSession.InterruptionType(rawValue: raw) == .began
    else { return }
    stop(reason: "interrupted")
  }

  private func startEngine() throws {
    let input = engine.inputNode
    // Echo cancellation: the model must not hear its own voice from the speaker.
    if !input.isVoiceProcessingEnabled {
      try input.setVoiceProcessingEnabled(true)
    }
    if engine.attachedNodes.contains(player) == false {
      engine.attach(player)
    }
    engine.connect(player, to: engine.mainMixerNode, format: playFormat)
    installTap()
    if configurationObserver == nil {
      // A route or session change stops the engine without restarting it.
      configurationObserver = NotificationCenter.default.addObserver(
        forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main
      ) { [weak self] _ in
        self?.restartEngine()
      }
    }
    engine.prepare()
    try engine.start()
    player.play()
  }

  /// The tap takes whatever format the input node delivers once running (voice processing can
  /// change rate and channel count); the converter follows the buffers, not a format read early.
  private func installTap() {
    let input = engine.inputNode
    input.removeTap(onBus: 0)
    converter = nil
    let rate = input.outputFormat(forBus: 0).sampleRate
    let frames = AVAudioFrameCount((rate > 0 ? rate : 48_000) * 0.05)
    input.installTap(onBus: 0, bufferSize: frames, format: nil) { [weak self] buffer, _ in
      self?.captured(buffer)
    }
  }

  private func restartEngine() {
    guard queue.sync(execute: { running }) else { return }
    engine.stop()
    installTap()
    engine.prepare()
    do {
      try engine.start()
      player.play()
    } catch {
      fail(
        "The microphone could not restart: \(error.localizedDescription)", state: .unavailable)
    }
  }

  private func wireConverter(for format: AVAudioFormat) -> AVAudioConverter? {
    if let converter, converter.inputFormat == format { return converter }
    let made = AVAudioConverter(from: format, to: wireFormat)
    made?.downmix = true
    converter = made
    return made
  }

  private func captured(_ buffer: AVAudioPCMBuffer) {
    let level = Self.rms(buffer)
    let isMuted: Bool = queue.sync {
      tapBuffers += 1
      inputLevel = max(level, inputLevel * 0.6)
      return muted || !running || !opened
    }
    guard !isMuted, let converter = wireConverter(for: buffer.format) else { return }
    let ratio = wireFormat.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 64
    guard let out = AVAudioPCMBuffer(pcmFormat: wireFormat, frameCapacity: capacity) else { return }
    var supplied = false
    var error: NSError?
    converter.convert(to: out, error: &error) { _, status in
      if supplied {
        status.pointee = .noDataNow
        return nil
      }
      supplied = true
      status.pointee = .haveData
      return buffer
    }
    guard error == nil, out.frameLength > 0, let samples = out.int16ChannelData else { return }
    let data = Data(bytes: samples[0], count: Int(out.frameLength) * 2)
    let event = "{\"type\":\"input_audio_buffer.append\",\"audio\":\"\(data.base64EncodedString())\"}"
    socket?.send(.string(event)) { _ in }
  }

  private func play(base64: String, itemId: String) {
    guard let data = Data(base64Encoded: base64), data.count >= 2 else { return }
    let count = data.count / 2
    guard let buffer = AVAudioPCMBuffer(pcmFormat: playFormat, frameCapacity: AVAudioFrameCount(count)),
      let channel = buffer.floatChannelData?[0]
    else { return }
    buffer.frameLength = AVAudioFrameCount(count)
    var peak: Float = 0
    data.withUnsafeBytes { raw in
      let samples = raw.bindMemory(to: Int16.self)
      for index in 0..<count {
        let value = Float(Int16(littleEndian: samples[index])) / 32_768
        channel[index] = value
        peak = max(peak, abs(value))
      }
    }
    let current: Int = queue.sync {
      playingItem = itemId
      pendingBuffers += 1
      outputLevel = max(outputLevel, peak)
      return generation
    }
    player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
      guard let self else { return }
      self.queue.async {
        guard current == self.generation else { return }
        self.playedFrames[itemId, default: 0] += count
        self.pendingBuffers = max(0, self.pendingBuffers - 1)
      }
    }
    if !player.isPlaying { player.play() }
  }

  /// He started talking over the reply: stop it and tell the model how much he heard.
  private func bargeIn() {
    let truncate: (String, Int)? = queue.sync {
      guard let item = playingItem, pendingBuffers > 0 else { return nil }
      generation += 1
      pendingBuffers = 0
      playingItem = nil
      let played = playedFrames[item] ?? 0
      return (item, played * 1000 / Int(Self.sampleRate))
    }
    player.stop()
    player.play()
    guard let (item, ms) = truncate else { return }
    send(
      json:
        "{\"type\":\"conversation.item.truncate\",\"item_id\":\"\(item)\",\"content_index\":0,\"audio_end_ms\":\(ms)}"
    )
  }

  private static func rms(_ buffer: AVAudioPCMBuffer) -> Float {
    guard let channel = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return 0 }
    var sum: Float = 0
    let frames = Int(buffer.frameLength)
    for index in 0..<frames { sum += channel[index] * channel[index] }
    return min(1, sqrt(sum / Float(frames)) * 4)
  }

  // MARK: Socket

  private func receive(on task: URLSessionWebSocketTask) {
    task.receive { [weak self] result in
      guard let self, task === self.socket else { return }
      switch result {
      case .failure(let error):
        self.fail(error.localizedDescription)
      case .success(let message):
        switch message {
        case .string(let text): self.handle(text)
        case .data(let data): self.handle(String(decoding: data, as: UTF8.self))
        @unknown default: break
        }
        self.receive(on: task)
      }
    }
  }

  private func handle(_ text: String) {
    guard let data = text.data(using: .utf8),
      let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      let type = object["type"] as? String
    else { return }
    switch type {
    case "response.output_audio.delta", "response.audio.delta":
      if let delta = object["delta"] as? String {
        play(base64: delta, itemId: object["item_id"] as? String ?? "")
      }
      return
    case "input_audio_buffer.speech_started":
      bargeIn()
    case "session.created":
      queue.sync { opened = true }
      onState?(.open, nil)
    default:
      break
    }
    onEvent?(text)
  }

  private func fail(_ message: String, state: State = .failed) {
    guard claimShutdown() else { return }
    tearDown()
    onState?(state, message)
  }

  private func startTimers() {
    let ping = DispatchSource.makeTimerSource(queue: queue)
    ping.schedule(deadline: .now() + 20, repeating: 20)
    ping.setEventHandler { [weak self] in
      self?.socket?.sendPing { _ in }
    }
    ping.resume()
    pingTimer = ping

    let levels = DispatchSource.makeTimerSource(queue: queue)
    levels.schedule(deadline: .now(), repeating: .milliseconds(66))
    levels.setEventHandler { [weak self] in
      guard let self else { return }
      let input = self.inputLevel
      let output = self.pendingBuffers > 0 ? self.outputLevel : 0
      self.inputLevel *= 0.7
      self.outputLevel *= 0.7
      self.onLevels?(input, output)
    }
    levels.resume()
    levelTimer = levels

    let watchdog = DispatchSource.makeTimerSource(queue: queue)
    watchdog.schedule(deadline: .now() + 1, repeating: 1)
    watchdog.setEventHandler { [weak self] in
      self?.checkMicrophone()
    }
    watchdog.resume()
    micWatchdog = watchdog
  }

  /// On `queue`. A tap that delivers nothing for three seconds gets one engine restart; a
  /// second stall ends the session with what the engine reports, instead of a silent "Listening".
  private func checkMicrophone() {
    guard running else { return }
    if tapBuffers != watchedTapBuffers {
      watchedTapBuffers = tapBuffers
      silentSeconds = 0
      return
    }
    silentSeconds += 1
    guard silentSeconds >= 3 else { return }
    silentSeconds = 0
    if micRestarts == 0 {
      micRestarts += 1
      DispatchQueue.main.async { [weak self] in self?.restartEngine() }
      return
    }
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      let format = self.engine.inputNode.outputFormat(forBus: 0)
      let route = AVAudioSession.sharedInstance().currentRoute.inputs
        .map(\.portType.rawValue).joined(separator: ",")
      self.fail(
        "The microphone delivers no audio (input \(Int(format.sampleRate)) Hz, "
          + "\(format.channelCount) ch, engine \(self.engine.isRunning ? "running" : "stopped"), "
          + "route \(route.isEmpty ? "none" : route), "
          + "permission \(AVAudioApplication.shared.recordPermission == .granted ? "granted" : "not granted"))",
        state: .unavailable
      )
    }
  }

  func urlSession(
    _ session: URLSession, webSocketTask: URLSessionWebSocketTask,
    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?
  ) {
    let text = reason.flatMap { String(data: $0, encoding: .utf8) }
    let detail = text?.isEmpty == false ? text : "closed (\(closeCode.rawValue))"
    if closeCode == .normalClosure {
      stop(reason: detail)
    } else {
      fail(detail ?? "closed")
    }
  }
}
