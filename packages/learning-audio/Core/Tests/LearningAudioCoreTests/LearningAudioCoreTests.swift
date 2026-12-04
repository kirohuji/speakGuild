import XCTest
import AVFoundation
import CryptoKit
import ZIPFoundation
@testable import LearningAudioCore

final class LearningAudioCoreTests: XCTestCase {
    private var root: URL!

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("learning-audio-tests-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try FileManager.default.removeItem(at: root)
    }

    func testCompositionUsesOneMediaTimelineWithUnscaledGaps() async throws {
        let fixture = try makeFixture()
        let provider = AudioAssetProvider(root: root)
        let builder = try PreparedItemBuilder(provider: provider, root: root)
        for rate in [0.75, 1, 1.25, 1.5] {
            let prepared = try await builder.build(entry: fixture.entry, assets: fixture.assets,
                                                   settings: PlaybackSettings(speechRate: rate))
            XCTAssertEqual(prepared.durationMs, (0.8 / rate + 1 + 3.2 / rate + 2) * 1000, accuracy: 2)
            XCTAssertEqual(prepared.spans.map(\.kind), [.word, .gap, .example, .gap])
            for span in prepared.spans where span.kind == .gap {
                XCTAssertEqual(span.endMs - span.startMs, span.startMs < 2000 ? 1000 : 2000, accuracy: 2)
            }
            XCTAssertFalse(prepared.makePlayerItem() === prepared.makePlayerItem())
            XCTAssertEqual(prepared.phase(at: prepared.spans[2].startMs + 10), .example)
        }
    }

    func testRenderedCompositionContainsSpeechAndActualSilenceAtExpectedPositions() async throws {
        let fixture = try makeFixture()
        let builder = try PreparedItemBuilder(provider: AudioAssetProvider(root: root), root: root)
        let prepared = try await builder.build(entry: fixture.entry, assets: fixture.assets,
                                               settings: PlaybackSettings(speechRate: 1.5))
        let samples = try await render(prepared.composition)
        XCTAssertEqual(Double(samples.count) / 48000, prepared.durationMs / 1000, accuracy: 0.08)
        func rms(at seconds: Double) -> Double {
            let start = Int(seconds * 48000)
            let values = samples[start..<min(samples.count, start + 4800)]
            return sqrt(values.reduce(0) { $0 + Double($1 * $1) } / Double(values.count))
        }
        XCTAssertGreaterThan(rms(at: 0.1), 0.05)
        XCTAssertLessThan(rms(at: 0.8), 0.001)
        XCTAssertGreaterThan(rms(at: 2), 0.05)
        XCTAssertLessThan(rms(at: 4.5), 0.001)
        func frequency(from start: Double, to end: Double) -> Double {
            let values = Array(samples[Int(start * 48000)..<Int(end * 48000)])
            let crossings = zip(values, values.dropFirst()).filter { $0.0 <= 0 && $0.1 > 0 }.count
            return Double(crossings) / (end - start)
        }
        XCTAssertEqual(frequency(from: 0.12, to: 0.42), 440, accuracy: 20)
        XCTAssertEqual(frequency(from: 2, to: 2.5), 660, accuracy: 20)
    }

    @MainActor
    func testOnePlayerPausesAndResumesInEveryTimelineRegion() async throws {
        let fixture = try makeFixture()
        let builder = try PreparedItemBuilder(provider: AudioAssetProvider(root: root), root: root)
        let prepared = try await builder.build(entry: fixture.entry, assets: fixture.assets, settings: PlaybackSettings())
        let item = prepared.makePlayerItem()
        let player = AVPlayer(playerItem: item)
        player.isMuted = true
        player.automaticallyWaitsToMinimizeStalling = false
        defer { player.pause(); player.replaceCurrentItem(with: nil) }
        for span in prepared.spans.prefix(3) {
            let target = span.startMs / 1000 + 0.1
            await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                player.seek(to: CMTime(seconds: target, preferredTimescale: 48000),
                            toleranceBefore: .zero, toleranceAfter: .zero) { _ in continuation.resume() }
            }
            player.playImmediately(atRate: 1)
            for _ in 0..<80 {
                if player.currentTime().seconds > target + 0.04 { break }
                try await Task.sleep(nanoseconds: 25_000_000)
            }
            XCTAssertGreaterThan(player.currentTime().seconds, target + 0.03,
                                 "transport=\(player.timeControlStatus.rawValue) item=\(item.status.rawValue) waiting=\(String(describing: player.reasonForWaitingToPlay)) error=\(String(describing: item.error))")
            player.pause()
            let pin = player.currentTime().seconds
            try await Task.sleep(nanoseconds: 120_000_000)
            XCTAssertEqual(player.currentTime().seconds, pin, accuracy: 0.02)
            XCTAssertTrue(player.currentItem === item)
            player.playImmediately(atRate: 1)
            for _ in 0..<80 {
                if player.currentTime().seconds > pin + 0.04 { break }
                try await Task.sleep(nanoseconds: 25_000_000)
            }
            XCTAssertGreaterThan(player.currentTime().seconds, pin + 0.03)
            player.pause()
        }
    }

    func testWordOnlyAndMissingExampleHaveNoExtraInternalGap() async throws {
        let fixture = try makeFixture()
        let builder = try PreparedItemBuilder(provider: AudioAssetProvider(root: root), root: root)
        let word = try await builder.build(entry: fixture.entry, assets: fixture.assets,
                                          settings: PlaybackSettings(contentMode: .word))
        XCTAssertEqual(word.spans.map(\.kind), [.word, .gap])
        XCTAssertEqual(word.durationMs, 2800, accuracy: 2)
        let missing = LearningEntry(id: "missing", title: "hello", wordUsAssetId: "word")
        let prepared = try await builder.build(entry: missing, assets: fixture.assets, settings: PlaybackSettings())
        XCTAssertEqual(prepared.spans.map(\.kind), [.word, .gap])
        do {
            _ = try await builder.build(entry: missing, assets: fixture.assets,
                                        settings: PlaybackSettings(contentMode: .example))
            XCTFail("A missing selected role must not create a silence-only loop")
        } catch let error as LearningAudioError { XCTAssertEqual(error.code, "NO_PLAYABLE_AUDIO") }
    }

    func testOriginalSettingsRepeatTheWholeRecipeAndStopBeforeNextWord() async throws {
        let fixture = try makeFixture()
        let builder = try PreparedItemBuilder(provider: AudioAssetProvider(root: root), root: root)
        let settings = PlaybackSettings(speechRate: 1.5, itemGapMs: 3000,
            repeatCount: 3, autoNext: false, wordExampleGapMs: 3000)
        let prepared = try await builder.build(entry: fixture.entry, assets: fixture.assets, settings: settings)
        XCTAssertEqual(prepared.spans.map(\.kind), Array(repeating: [TimelineSpan.Kind.word, .gap, .example, .gap], count: 3).flatMap { $0 })
        XCTAssertEqual(prepared.durationMs, 3 * (4.0 / 1.5 + 6) * 1000, accuracy: 3)
        XCTAssertNil(settings.successor(of: 0, count: 2))
        XCTAssertEqual(PlaybackSettings(loopMode: .item, autoNext: false).successor(of: 1, count: 2), 1)
        XCTAssertThrowsError(try PlaybackSettings(repeatCount: 4).validate())
        let preview = try await builder.build(entry: fixture.entry, assets: fixture.assets,
            settings: PlaybackSettings(contentMode: .example), includeTrailingGap: false)
        XCTAssertEqual(preview.spans.map(\.kind), [.example])
        XCTAssertEqual(preview.durationMs, 3200, accuracy: 2)
    }

    func testArchiveMaterializesOnlyRequestedEntryAndCanReuseReceiptOffline() async throws {
        let source = root.appendingPathComponent("source.wav")
        try tone(seconds: 0.4, frequency: 440).write(to: source)
        let archiveURL = root.appendingPathComponent("pack.zip")
        let archive = try Archive(url: archiveURL, accessMode: .create)
        try archive.addEntry(with: "audio/word.wav", fileURL: source)
        let unused = root.appendingPathComponent("unused.wav")
        try tone(seconds: 0.8, frequency: 660).write(to: unused)
        try archive.addEntry(with: "audio/unused.wav", fileURL: unused)
        let digest = SHA256.hash(data: try Data(contentsOf: source)).map { String(format: "%02x", $0) }.joined()
        let descriptor = AudioAssetDescriptor(
            id: "zipped", sha256: digest,
            archive: .init(archiveRelativePath: "pack.zip", entryPath: "audio/word.wav")
        )
        let provider = AudioAssetProvider(root: root)
        async let first = provider.resolve(descriptor)
        async let second = provider.resolve(descriptor)
        let (one, two) = try await (first, second)
        XCTAssertEqual(one, two)
        XCTAssertTrue(one.isFileURL)
        XCTAssertEqual(try Data(contentsOf: one), try Data(contentsOf: source))
        let files = try FileManager.default.contentsOfDirectory(atPath: root.appendingPathComponent("offline-assets").path)
        XCTAssertEqual(files.count, 1)
        try FileManager.default.removeItem(at: archiveURL)
        let newProvider = AudioAssetProvider(root: root)
        let reused = try await newProvider.resolve(descriptor)
        XCTAssertEqual(reused, one)
    }

    func testArchiveRepairsCorruptedContentAddressedFile() async throws {
        let source = root.appendingPathComponent("source.wav")
        let bytes = try tone(seconds: 0.2, frequency: 440)
        try bytes.write(to: source)
        let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        let archiveURL = root.appendingPathComponent("pack.zip")
        let archive = try Archive(url: archiveURL, accessMode: .create)
        try archive.addEntry(with: "word.wav", fileURL: source)
        let destination = root.appendingPathComponent("offline-assets/" + digest + ".wav")
        try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("corrupted".utf8).write(to: destination)
        let asset = AudioAssetDescriptor(id: "repair", sha256: digest,
            localRelativePath: "offline-assets/" + digest + ".wav",
            archive: .init(archiveRelativePath: "pack.zip", entryPath: "word.wav"))
        let provider = AudioAssetProvider(root: root)
        let resolved = try await provider.resolve(asset)
        XCTAssertEqual(resolved, destination)
        XCTAssertEqual(try Data(contentsOf: resolved), bytes)
    }

    func testMissingOfflineSourcesFailLocallyEvenForLegacyNetworkDescriptors() async throws {
        // An older persisted manifest may contain a remote URL and allow-network
        // flags. The local provider must never turn a missing file into a request.
        let json = Data("""
        {"version":1,"id":"legacy","ownerId":"owner","title":"Offline",
         "allowsNetwork":true,"allowsCellular":true,
         "entries":[{"id":"word","title":"word","wordUsAssetId":"audio"}],
         "assets":{"audio":{"id":"audio","revision":"1","remoteURL":"http://127.0.0.1:1/audio.mp3"}}}
        """.utf8)
        let manifest = try JSONDecoder().decode(LearningManifest.self, from: json)
        try manifest.validate()
        let provider = AudioAssetProvider(root: root)
        do {
            _ = try await provider.resolve(manifest.assets["audio"]!)
            XCTFail("Missing local audio must fail")
        } catch let error as LearningAudioError {
            XCTAssertEqual(error.code, "ASSET_MISSING")
        }
        do {
            _ = try await provider.resolve(.init(id: "missing-pack",
                archive: .init(archiveRelativePath: "missing.zip", entryPath: "audio.mp3")))
            XCTFail("Missing retained package must fail")
        } catch let error as LearningAudioError {
            XCTAssertEqual(error.code, "ASSET_ARCHIVE_MISSING")
        }
    }

    func testInvalidPathsHashesAndManifestAreRejected() async throws {
        XCTAssertThrowsError(try AudioAssetProvider.containedURL(root: root, relativePath: "../outside.wav"))
        let outside = root.deletingLastPathComponent().appendingPathComponent("outside-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: outside, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: outside) }
        try FileManager.default.createSymbolicLink(at: root.appendingPathComponent("escape"), withDestinationURL: outside)
        XCTAssertThrowsError(try AudioAssetProvider.containedURL(root: root, relativePath: "escape/source.wav"))
        let source = root.appendingPathComponent("invalid.wav")
        try tone(seconds: 0.1, frequency: 440).write(to: source)
        do {
            _ = try await AudioAssetProvider(root: root).resolve(
                .init(id: "invalid", sha256: String(repeating: "0", count: 64), localRelativePath: "invalid.wav")
            )
            XCTFail("A corrupt source must never be returned")
        } catch {}
        let entry = LearningEntry(id: "one", title: "hello", wordUsAssetId: "unknown")
        XCTAssertThrowsError(try LearningManifest(id: "m", ownerId: "u", title: "t", entries: [entry], assets: [:]).validate())
        XCTAssertThrowsError(try PlaybackSettings(speechRate: 0).validate())
    }

    func testLoopModesAndLeases() async throws {
        XCTAssertNil(PlaybackSettings().successor(of: 2, count: 3))
        XCTAssertEqual(PlaybackSettings(loopMode: .all).successor(of: 2, count: 3), 0)
        XCTAssertEqual(PlaybackSettings(loopMode: .item).successor(of: 1, count: 3), 1)
        let provider = AudioAssetProvider(root: root)
        let assets = [AudioAssetDescriptor(id: "one", localRelativePath: "offline-assets/one.wav",
                                          archive: .init(archiveRelativePath: "pack.zip", entryPath: "one.wav"))]
        try await provider.writeLease(id: "session", assets: assets)
        XCTAssertTrue(AudioAssetProvider.isLeased(root: root, relativePath: "pack.zip"))
        await provider.removeLease(id: "session")
        XCTAssertFalse(AudioAssetProvider.isLeased(root: root, relativePath: "pack.zip"))
    }

    private func makeFixture() throws -> (entry: LearningEntry, assets: [String: AudioAssetDescriptor]) {
        try tone(seconds: 0.8, frequency: 440).write(to: root.appendingPathComponent("word.wav"))
        try tone(seconds: 3.2, frequency: 660).write(to: root.appendingPathComponent("example.wav"))
        return (
            LearningEntry(id: "hello", title: "hello", exampleText: "Hello there.",
                          wordUsAssetId: "word", exampleAssetId: "example"),
            ["word": .init(id: "word", localRelativePath: "word.wav"),
             "example": .init(id: "example", localRelativePath: "example.wav")]
        )
    }

    private func tone(seconds: Double, frequency: Double) -> Data {
        let count = Int(seconds * 48000)
        var data = PreparedItemBuilder.makeSilenceWAV(seconds: 0)
        var riff = UInt32(36 + count * 2).littleEndian
        var length = UInt32(count * 2).littleEndian
        withUnsafeBytes(of: &riff) { data.replaceSubrange(4..<8, with: $0) }
        withUnsafeBytes(of: &length) { data.replaceSubrange(40..<44, with: $0) }
        for index in 0..<count {
            var sample = Int16(sin(Double(index) * frequency * 2 * .pi / 48000) * 12000).littleEndian
            withUnsafeBytes(of: &sample) { data.append(contentsOf: $0) }
        }
        return data
    }

    private func render(_ composition: AVComposition) async throws -> [Float] {
        let reader = try AVAssetReader(asset: composition)
        let output = AVAssetReaderAudioMixOutput(
            audioTracks: try await composition.load(.tracks),
            audioSettings: [
                AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 48000,
                AVNumberOfChannelsKey: 1, AVLinearPCMBitDepthKey: 32,
                AVLinearPCMIsFloatKey: true, AVLinearPCMIsNonInterleaved: false
            ]
        )
        output.audioTimePitchAlgorithm = .spectral
        reader.add(output)
        guard reader.startReading() else { throw reader.error ?? LearningAudioError("RENDER_FAILED", "Cannot start reader") }
        var samples: [Float] = []
        while let sample = output.copyNextSampleBuffer(), let block = CMSampleBufferGetDataBuffer(sample) {
            var data = Data(count: CMBlockBufferGetDataLength(block))
            let result = data.withUnsafeMutableBytes { bytes in
                CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: bytes.count, destination: bytes.baseAddress!)
            }
            XCTAssertEqual(result, kCMBlockBufferNoErr)
            data.withUnsafeBytes { samples.append(contentsOf: $0.bindMemory(to: Float.self)) }
        }
        if reader.status == .failed { throw reader.error! }
        return samples
    }
}
