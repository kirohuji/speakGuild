import UIKit
import AVFoundation
import MediaPlayer
import CryptoKit
import ZIPFoundation
import LearningAudioCore

/// Standalone simulator app: exercises the actual session, without a WebView or JS.
@main
final class SessionHarness: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    private var assertions = 0
    private let resultPrefix = "MANYU_SESSION_TEST"

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        window.rootViewController = UIViewController()
        window.makeKeyAndVisible()
        self.window = window
        Task { @MainActor in
            do { try await runTests(); finish(success: true, message: "All assertions passed") }
            catch { finish(success: false, message: error.localizedDescription) }
        }
        return true
    }

    @MainActor private func runTests() async throws {
        let root = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let source = root.appendingPathComponent("fixtures")
        try FileManager.default.createDirectory(at: source, withIntermediateDirectories: true)
        // Source audio is silent so automated simulator tests do not make sound.
        try PreparedItemBuilder.makeSilenceWAV(seconds: 1).write(to: source.appendingPathComponent("word.wav"))
        try PreparedItemBuilder.makeSilenceWAV(seconds: 1).write(to: source.appendingPathComponent("example.wav"))
        let manifest = LearningManifest(
            id: "harness-v1", ownerId: "test-owner", title: "Native session test",
            entries: [
                .init(id: "first", title: "first", wordUsAssetId: "word", exampleAssetId: "example"),
                .init(id: "second", title: "second", wordUsAssetId: "word"),
                .init(id: "missing", title: "missing")
            ],
            assets: [
                "word": .init(id: "word", localRelativePath: "fixtures/word.wav"),
                "example": .init(id: "example", localRelativePath: "fixtures/example.wav"),
                "alternate": .init(id: "alternate", localRelativePath: "fixtures/example.wav")
            ]
        )
        let path = "test-manifest.json"
        try JSONEncoder().encode(manifest).write(to: root.appendingPathComponent(path), options: .atomic)
        let session = LearningPlaybackSession.shared
        try check(session.snapshot()["protocolVersion"] as? Int == 2, "original UI protocol version")
        let initial = PlaybackSettings(itemGapMs: 1000)
        _ = try await session.load(path: path, initialSettings: initial, startItemId: "first", requestId: UUID().uuidString)
        try await wait("initial paused") { self.status(session) == "paused" && self.title(session) == "first" }
        try check(session.snapshot()["desiredPlaying"] as? Bool == false, "load must not autoplay")
        try check(abs(number(session, "durationMs") - 4000) < 5, "compound duration")
        try await wait("paused metadata published before play") {
            self.metadataNumber(session, MPMediaItemPropertyPlaybackDuration) > 0
                && self.metadataNumber(session, MPNowPlayingInfoPropertyPlaybackRate) == 0
        }
        if #available(iOS 16.0, *) {
            try check(session.usesSystemNowPlayingClock, "system publishes directly from the AVPlayer clock")
            try check(session.manualNowPlayingWriteCount == 0, "automatic publishing never also writes a manual clock")
            try await wait("the session owns system remote controls") { session.systemNowPlayingIsActive }
        }
        let systemSessionIdentity = session.systemNowPlayingSessionIdentity

        for (label, target) in [("word", 200.0), ("gap", 1300.0), ("example", 2300.0)] {
            _ = try action(session, ["type": "seek", "runId": session.snapshot()["runId"]!, "positionMs": target])
            try await wait("seek " + label) { abs(self.number(session, "positionMs") - target) < 40 }
            _ = try action(session, ["type": "play"])
            try await wait("playing " + label) { self.status(session) == "playing" && self.number(session, "positionMs") > target + 30 }
            let identity = session.nowPlayingInfoSnapshot?[MPNowPlayingInfoPropertyExternalContentIdentifier] as? String
            let run = session.snapshot()["runId"] as? String
            _ = try action(session, ["type": "pause"])
            let pin = number(session, "positionMs")
            var samples: [[String: Any]?] = []
            for _ in 0..<16 {
                samples.append(session.nowPlayingInfoSnapshot)
                try await Task.sleep(nanoseconds: 12_000_000)
            }
            try check(abs(number(session, "positionMs") - pin) < 25, label + " remains frozen")
            try check(samples.allSatisfy { $0 != nil }, label + " system card never clears on pause")
            try check(samples.allSatisfy {
                ($0?[MPMediaItemPropertyPlaybackDuration] as? NSNumber)?.doubleValue == 4
                    && ($0?[MPNowPlayingInfoPropertyPlaybackRate] as? NSNumber)?.doubleValue == 0
            }, label + " system duration is stable and paused rate stays zero")
            let elapsed = samples.compactMap { ($0?[MPNowPlayingInfoPropertyElapsedPlaybackTime] as? NSNumber)?.doubleValue }.map { $0 * 1000 }
            try check(elapsed.count == samples.count && elapsed.allSatisfy { abs($0 - pin) < 30 }, label + " system elapsed stays at the actual paused position")
            try check(samples.allSatisfy { ($0?[MPNowPlayingInfoPropertyExternalContentIdentifier] as? String) == identity }
                && session.snapshot()["runId"] as? String == run, label + " pause never replaces the media item")
            _ = try action(session, ["type": "pause"])
            try check(abs(number(session, "positionMs") - pin) < 25, label + " duplicate pause is idempotent")
            if #available(iOS 16.0, *) {
                try check(session.manualNowPlayingWriteCount == 0, label + " pause and late callbacks never rewrite a manual timeline")
            }
            _ = try action(session, ["type": "play"])
            try await wait("resume " + label) { self.number(session, "positionMs") > pin + 30 }
            try check(metadataNumber(session, MPNowPlayingInfoPropertyElapsedPlaybackTime) * 1000 >= pin - 30,
                label + " resume preserves the system elapsed anchor")
            _ = try action(session, ["type": "pause"])
        }

        _ = try action(session, ["type": "updateSettings", "settings": ["speechRate": 1.5]])
        try check(abs(number(session, "durationMs") - 4000) < 5, "settings do not rebuild current item")
        try check(session.snapshot()["pendingSettings"] is [String: Any], "pending settings visible")

        // Persist an old-rate timeline with a pending new rate, then restore exactly.
        _ = try action(session, ["type": "seek", "runId": session.snapshot()["runId"]!, "positionMs": 1200.0])
        try await wait("bookmark seek") { abs(self.number(session, "positionMs") - 1200) < 40 }
        _ = try action(session, ["type": "stop"])
        try check(session.nowPlayingInfoSnapshot == nil, "stop clears system metadata")
        _ = try await session.load(path: path, initialSettings: initial, startItemId: nil, requestId: UUID().uuidString)
        try await wait("restore bookmark") { self.status(session) == "paused" && abs(self.number(session, "positionMs") - 1200) < 40 }
        try check(abs(number(session, "durationMs") - 4000) < 5, "bookmark uses frozen active settings")
        _ = try action(session, ["type": "replayItem"])
        try await wait("new rate") { abs(self.number(session, "durationMs") - (2000 / 1.5 + 2000)) < 5 }
        _ = try action(session, ["type": "pause"])

        // next is idempotent, even when its first preparation has not finished.
        let request = UUID().uuidString
        _ = try action(session, ["type": "nextItem"], requestId: request)
        _ = try action(session, ["type": "nextItem"], requestId: request)
        try await wait("next only once") { self.title(session) == "second" && self.status(session) == "paused" }
        _ = try action(session, ["type": "selectItem", "itemId": "first"])
        _ = try action(session, ["type": "selectItem", "itemId": "second"])
        _ = try action(session, ["type": "selectItem", "itemId": "first"])
        try await wait("latest selection wins") { self.title(session) == "first" && self.status(session) == "paused" }
        try await Task.sleep(nanoseconds: 150_000_000)
        try check(title(session) == "first", "late preparation cannot overwrite selection")
        _ = try action(session, ["type": "nextItem"])
        _ = try action(session, ["type": "previousItem"])
        try await wait("rapid next then previous preserves command order") { self.title(session) == "first" && self.status(session) == "paused" }

        // Automatic queue progression must work with no JS or completion command.
        _ = try action(session, ["type": "updateSettings", "settings": ["contentMode": "word", "speechRate": 1.0]])
        _ = try action(session, ["type": "replayItem"])
        try await wait("auto advance") { self.title(session) == "second" && self.status(session) == "playing" }
        try await wait("unplayable final entry ends once", seconds: 8) { self.status(session) == "ended" }
        try check(title(session) == "second", "missing final item never wraps a sequential queue")
        try check(abs(number(session, "positionMs") - number(session, "durationMs")) < 5, "ended is pinned to duration")
        try await wait("ended system progress is frozen") { self.metadataNumber(session, MPNowPlayingInfoPropertyPlaybackRate) == 0 }
        try check(abs(metadataNumber(session, MPNowPlayingInfoPropertyElapsedPlaybackTime) * 1000 - number(session, "durationMs")) < 30,
            "finished item remains in the player and system card holds its end")
        _ = try action(session, ["type": "pause"])
        try check(status(session) == "ended", "late pause preserves end of queue")
        _ = try action(session, ["type": "play"])
        try await wait("play restarts ended queue") { self.title(session) == "first" && self.status(session) == "playing" }

        _ = try action(session, ["type": "pause"])
        _ = try action(session, ["type": "seek", "runId": session.snapshot()["runId"]!, "positionMs": 200.0])
        try await wait("preview origin") { abs(self.number(session, "positionMs") - 200) < 40 }
        let originalRun = session.snapshot()["runId"] as! String
        _ = try action(session, ["type": "previewExample", "assetId": "alternate"])
        try await wait("native alternate example") { session.snapshot()["previewState"] as? String == "playing" }
        _ = try action(session, ["type": "pause"])
        try await wait("preview pause") { session.snapshot()["previewState"] as? String == "paused" }
        try await Task.sleep(nanoseconds: 150_000_000)
        try check(abs(number(session, "positionMs") - 200) < 40, "example never changes original compound position")
        _ = try action(session, ["type": "play"])
        try await wait("preview finishes while original stays paused") {
            session.snapshot()["previewAssetId"] is NSNull && self.status(session) == "paused"
        }
        try check(session.snapshot()["runId"] as? String == originalRun, "preview retains original immutable player item")
        _ = try action(session, ["type": "play"])
        try await wait("queue plays before preview") { self.status(session) == "playing" && self.number(session, "positionMs") > 250 }
        let reconnectRun = session.snapshot()["runId"] as! String
        let reconnectPosition = number(session, "positionMs")
        _ = try await session.load(path: path, initialSettings: initial, startItemId: nil, requestId: UUID().uuidString)
        try check(session.snapshot()["runId"] as? String == reconnectRun && session.snapshot()["desiredPlaying"] as? Bool == true
            && number(session, "positionMs") >= reconnectPosition, "reopening original UI leaves native playback untouched")
        _ = try action(session, ["type": "previewExample", "assetId": "alternate"])
        try await wait("preview while queue was playing") { session.snapshot()["previewState"] as? String == "playing" }
        let previewPin = number(session, "positionMs")
        try await wait("native preview completion resumes queue without JS") {
            session.snapshot()["previewAssetId"] is NSNull && self.status(session) == "playing"
        }
        try check(number(session, "positionMs") >= previewPin && number(session, "positionMs") < previewPin + 200, "preview resumes original position")
        _ = try action(session, ["type": "previewExample", "assetId": "alternate"])
        try await wait("preview before selection") { session.snapshot()["previewState"] as? String == "playing" }
        _ = try action(session, ["type": "selectItem", "itemId": "second"])
        try await wait("selection cancels preview") { self.title(session) == "second" && self.status(session) == "playing" }
        _ = try action(session, ["type": "pause"])
        try await Task.sleep(nanoseconds: 1_100_000_000)
        try check(title(session) == "second" && status(session) == "paused", "late example cannot resume discarded selection")
        _ = try action(session, ["type": "updateSettings", "settings": ["repeatCount": 2, "autoNext": false]])
        _ = try action(session, ["type": "replayItem"])
        try await wait("two repeats in one compound") { abs(self.number(session, "durationMs") - 4000) < 5 }
        try await wait("auto next disabled stops on same word", seconds: 8) { self.status(session) == "ended" }
        try check(title(session) == "second", "auto next disabled never advances or wraps")
        _ = try action(session, ["type": "stop"])
        _ = try await session.load(path: path, initialSettings: initial, startItemId: nil, requestId: UUID().uuidString)
        try await wait("completed bookmark restores paused at start of same word") {
            self.title(session) == "second" && self.status(session) == "paused" && self.number(session, "positionMs") < 40
        }
        _ = try action(session, ["type": "play"])
        try await wait("replay stays on stopped word") { self.title(session) == "second" && self.status(session) == "playing" }
        _ = try action(session, ["type": "updateSettings", "settings": ["repeatCount": 1, "autoNext": true, "loopMode": "item"]])
        _ = try action(session, ["type": "replayItem"])
        try await wait("single word loop prepared") { abs(self.number(session, "durationMs") - 2000) < 5 }
        let loopingRun = session.snapshot()["runId"] as! String
        try await wait("infinite word repeat advances natively", seconds: 5) {
            self.title(session) == "second" && session.snapshot()["runId"] as? String != loopingRun && self.status(session) == "playing"
        }

        _ = try action(session, ["type": "stop"])
        await session.waitForCleanup()
        try await wait("leases released") { !AudioAssetProvider.isLeased(root: root, relativePath: "fixtures/word.wav") }
        let migrated = LearningManifest(id: "fallback-" + UUID().uuidString, ownerId: manifest.ownerId,
            title: manifest.title, entries: manifest.entries, assets: manifest.assets)
        try JSONEncoder().encode(migrated).write(to: root.appendingPathComponent(path), options: .atomic)
        _ = try await session.load(path: path, initialSettings: initial, startItemId: nil,
            requestId: UUID().uuidString, fallbackStartItemId: "second")
        try await wait("legacy selection becomes initial native word") { self.title(session) == "second" && self.status(session) == "paused" }
        _ = try action(session, ["type": "stop"])
        _ = try await session.load(path: path, initialSettings: initial, startItemId: nil,
            requestId: UUID().uuidString, fallbackStartItemId: "first")
        try await wait("native bookmark takes precedence over stale UI selection") { self.title(session) == "second" && self.status(session) == "paused" }
        _ = try action(session, ["type": "stop"])
        await session.waitForCleanup()
        try await testLocalArchiveQueue(session, root: root)
        if #available(iOS 16.0, *) {
            try check(session.systemNowPlayingSessionIdentity == systemSessionIdentity,
                "book changes and stop/reload reuse the same system session and player observers")
            try check(session.manualNowPlayingWriteCount == 0,
                "play, pause, seek, preview, loop and book changes never publish a manual clock")
        }
    }

    @MainActor private func testLocalArchiveQueue(_ session: LearningPlaybackSession, root: URL) async throws {
        let near = PreparedItemBuilder.makeSilenceWAV(seconds: 1)
        let distant = PreparedItemBuilder.makeSilenceWAV(seconds: 2)
        func hash(_ bytes: Data) -> String {
            SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        }
        let nearPath = "offline-assets/" + hash(near) + ".wav"
        let distantPath = "offline-assets/" + hash(distant) + ".wav"
        for path in [nearPath, distantPath] { try? FileManager.default.removeItem(at: root.appendingPathComponent(path)) }
        let archivePath = "fixtures/offline-" + UUID().uuidString + ".zip"
        let archiveURL = root.appendingPathComponent(archivePath)
        let distantURL = root.appendingPathComponent("fixtures/distant.wav")
        try distant.write(to: distantURL)
        let archive = try Archive(url: archiveURL, accessMode: .create)
        try archive.addEntry(with: "audio/near.wav", fileURL: root.appendingPathComponent("fixtures/word.wav"))
        try archive.addEntry(with: "audio/distant.wav", fileURL: distantURL)
        let manifest = LearningManifest(
            id: UUID().uuidString, ownerId: "test-owner", title: "ZIP only",
            entries: (0..<20).map { .init(id: "zip-\($0)", title: "zip-\($0)", wordUsAssetId: $0 < 3 ? "near" : "distant") },
            assets: [
                "near": .init(id: "near", sha256: hash(near),
                    archive: .init(archiveRelativePath: archivePath, entryPath: "audio/near.wav")),
                "distant": .init(id: "distant", sha256: hash(distant),
                    archive: .init(archiveRelativePath: archivePath, entryPath: "audio/distant.wav")),
            ]
        )
        let path = "offline-manifest.json"
        try JSONEncoder().encode(manifest).write(to: root.appendingPathComponent(path), options: .atomic)
        let settings = PlaybackSettings(contentMode: .word, itemGapMs: 1000)
        _ = try await session.load(path: path, initialSettings: settings, startItemId: "zip-0", requestId: UUID().uuidString)
        try await wait("ZIP queue prepares paused with at most three compositions") {
            self.status(session) == "paused" && session.snapshot()["bufferedItemCount"] as? Int == 3
        }
        try check(session.snapshot()["itemCount"] as? Int == 20, "all ZIP metadata is available without extracting every entry")
        try check(FileManager.default.fileExists(atPath: root.appendingPathComponent(nearPath).path), "near ZIP audio materializes as a local file")
        try check(!FileManager.default.fileExists(atPath: root.appendingPathComponent(distantPath).path), "paused queue does not extract distant audio")
        try check(AudioAssetProvider.isLeased(root: root, relativePath: archivePath), "active retained ZIP is protected")
        _ = try action(session, ["type": "selectItem", "itemId": "zip-19"])
        try await wait("distant selection extracts locally and stays paused") { self.title(session) == "zip-19" && self.status(session) == "paused" }
        try check(FileManager.default.fileExists(atPath: root.appendingPathComponent(distantPath).path), "selected distant ZIP audio is now materialized")
        _ = try action(session, ["type": "play"])
        try await wait("extracted ZIP audio plays through the native session") { self.status(session) == "playing" && self.number(session, "positionMs") > 30 }
        _ = try action(session, ["type": "stop"])
        await session.waitForCleanup()
        try check(!AudioAssetProvider.isLeased(root: root, relativePath: archivePath), "stop releases retained ZIP")
        try FileManager.default.removeItem(at: archiveURL)

        let missing = LearningManifest(id: UUID().uuidString, ownerId: "test-owner", title: "Missing offline audio",
            entries: [.init(id: "missing", title: "missing", wordUsAssetId: "not-downloaded")],
            assets: ["not-downloaded": .init(id: "not-downloaded")])
        try JSONEncoder().encode(missing).write(to: root.appendingPathComponent(path), options: .atomic)
        _ = try await session.load(path: path, initialSettings: settings, startItemId: nil, requestId: UUID().uuidString)
        try await wait("missing local audio reports an actionable failure") {
            self.status(session) == "failed" && (session.snapshot()["error"] as? [String: String])?["code"] == "ASSET_MISSING"
        }
        _ = try action(session, ["type": "stop"])
        await session.waitForCleanup()
    }

    @MainActor private func action(_ session: LearningPlaybackSession, _ value: [String: Any], requestId: String = UUID().uuidString) throws -> [String: Any] {
        try session.command(requestId: requestId, expectedSessionId: session.snapshot()["sessionId"] as! String, action: value)
    }

    @MainActor private func wait(_ name: String, seconds: Double = 5, until condition: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(seconds)
        while !condition() {
            if Date() >= deadline { throw LearningAudioError("TEST_TIMEOUT", name + ": " + String(describing: LearningPlaybackSession.shared.snapshot())) }
            try await Task.sleep(nanoseconds: 25_000_000)
        }
        assertions += 1
        print(resultPrefix + " PASS " + name)
        fflush(stdout)
    }

    private func check(_ value: Bool, _ name: String) throws {
        if !value { throw LearningAudioError("TEST_FAILED", name) }
        assertions += 1
        print(resultPrefix + " PASS " + name)
        fflush(stdout)
    }

    @MainActor private func status(_ session: LearningPlaybackSession) -> String { session.snapshot()["status"] as? String ?? "" }
    @MainActor private func title(_ session: LearningPlaybackSession) -> String { session.snapshot()["title"] as? String ?? "" }
    @MainActor private func number(_ session: LearningPlaybackSession, _ key: String) -> Double { session.snapshot()[key] as? Double ?? 0 }
    @MainActor private func metadataNumber(_ session: LearningPlaybackSession, _ key: String) -> Double {
        (session.nowPlayingInfoSnapshot?[key] as? NSNumber)?.doubleValue ?? -1
    }

    private func finish(success: Bool, message: String) {
        let result: [String: Any] = ["success": success, "assertions": assertions, "message": message]
        let root = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        if let data = try? JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]) {
            try? data.write(to: root.appendingPathComponent("test-result.json"), options: .atomic)
        }
        print(resultPrefix + (success ? " SUCCESS " : " FAILURE ") + String(assertions) + " " + message)
        fflush(stdout)
        exit(success ? 0 : 1)
    }
}
