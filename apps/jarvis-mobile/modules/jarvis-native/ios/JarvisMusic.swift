import Foundation
import MusicKit

/// Apple Music through the system player, so playback lives in the Music app
/// and keeps going after the voice session ends. Catalog search needs the
/// MusicKit App Service on the App ID and an active subscription to play.
enum JarvisMusic {
  private static func authorize() async throws {
    let status =
      MusicAuthorization.currentStatus == .notDetermined
      ? await MusicAuthorization.request() : MusicAuthorization.currentStatus
    guard status == .authorized else {
      throw JarvisNativeError.denied("Apple Music access is off for Jarvis in Settings.")
    }
  }

  static func play(query: String, kind: String?, shuffle: Bool) async throws -> [String: Any] {
    try await authorize()
    let player = SystemMusicPlayer.shared
    var playing: [String: Any] = [:]
    switch kind {
    case "album":
      var request = MusicCatalogSearchRequest(term: query, types: [Album.self])
      request.limit = 1
      guard let album = try await request.response().albums.first else {
        throw JarvisNativeError.notFound("No album matches \(query).")
      }
      player.queue = [album]
      playing = ["kind": "album", "title": album.title, "artist": album.artistName]
    case "playlist":
      var request = MusicCatalogSearchRequest(term: query, types: [Playlist.self])
      request.limit = 1
      guard let playlist = try await request.response().playlists.first else {
        throw JarvisNativeError.notFound("No playlist matches \(query).")
      }
      player.queue = [playlist]
      playing = ["kind": "playlist", "title": playlist.name, "curator": playlist.curatorName ?? ""]
    case "artist":
      var request = MusicCatalogSearchRequest(term: query, types: [Artist.self])
      request.limit = 1
      guard let artist = try await request.response().artists.first else {
        throw JarvisNativeError.notFound("No artist matches \(query).")
      }
      let detailed = try await artist.with([.topSongs])
      guard let songs = detailed.topSongs, !songs.isEmpty else {
        throw JarvisNativeError.notFound("\(artist.name) has no top songs.")
      }
      player.queue = SystemMusicPlayer.Queue(for: songs)
      playing = ["kind": "artist", "artist": artist.name, "songs": songs.count]
    default:
      var request = MusicCatalogSearchRequest(term: query, types: [Song.self])
      request.limit = 1
      guard let song = try await request.response().songs.first else {
        throw JarvisNativeError.notFound("No song matches \(query).")
      }
      player.queue = [song]
      playing = ["kind": "song", "title": song.title, "artist": song.artistName]
    }
    player.state.shuffleMode = shuffle ? .songs : .off
    try await player.play()
    return playing
  }

  static func control(_ action: String) async throws -> [String: Any] {
    let player = SystemMusicPlayer.shared
    switch action {
    case "pause": player.pause()
    case "resume": try await player.play()
    case "next": try await player.skipToNextEntry()
    case "previous": try await player.skipToPreviousEntry()
    case "restart": player.restartCurrentEntry()
    case "now_playing": break
    default: throw JarvisNativeError.invalid("Unknown music action \(action).")
    }
    return nowPlaying()
  }

  static func nowPlaying() -> [String: Any] {
    let player = SystemMusicPlayer.shared
    let status: String
    switch player.state.playbackStatus {
    case .playing: status = "playing"
    case .paused: status = "paused"
    case .stopped: status = "stopped"
    case .interrupted: status = "interrupted"
    case .seekingForward, .seekingBackward: status = "seeking"
    @unknown default: status = "unknown"
    }
    var result: [String: Any] = ["status": status]
    if let entry = player.queue.currentEntry {
      result["title"] = entry.title
      if let subtitle = entry.subtitle { result["subtitle"] = subtitle }
    }
    return result
  }
}
