import Foundation
import AVFoundation
import CryptoKit
import ObjectiveC

/// The item retains this handle as well as the builder's small LRU. Retiring a
/// builder must not unlink a file still held by AVPlayer / Now Playing.
fileprivate final class RenderedAudioFile: @unchecked Sendable {
    let url: URL
    init(url: URL) { self.url = url }
    deinit { try? FileManager.default.removeItem(at: url) }
}

private final class RenderedAudioLifetimeKey: NSObject, @unchecked Sendable {}

/// Configuration is complete before this handle is shared. Only the export
/// completion and AVFoundation's cancellation entry point cross executors.
private final class CancellableAudioExport: @unchecked Sendable {
    let session: AVAssetExportSession
    init(_ session: AVAssetExportSession) { self.session = session }
}

public final class PreparedLearningItem: @unchecked Sendable {
    public let entry: LearningEntry
    public let settings: PlaybackSettings
    public let composition: AVComposition
    public let spans: [TimelineSpan]
    public let sourceURLs: [URL]
    public let durationMs: Double
    public var playbackURL: URL? { renderedFile?.url }
    private let renderedFile: RenderedAudioFile?
    private static let lifetimeKey = RenderedAudioLifetimeKey()

    public convenience init(entry: LearningEntry, settings: PlaybackSettings, composition: AVComposition,
                spans: [TimelineSpan], sourceURLs: [URL]) {
        self.init(entry: entry, settings: settings, composition: composition, spans: spans,
                  sourceURLs: sourceURLs, renderedFile: nil, durationMs: composition.duration.seconds * 1000)
    }

    fileprivate init(entry: LearningEntry, settings: PlaybackSettings, composition: AVComposition,
                     spans: [TimelineSpan], sourceURLs: [URL], renderedFile: RenderedAudioFile?, durationMs: Double) {
        self.entry = entry
        self.settings = settings
        self.composition = composition
        self.spans = spans
        self.sourceURLs = sourceURLs
        self.renderedFile = renderedFile
        self.durationMs = durationMs
    }

    public func makePlayerItem() -> AVPlayerItem {
        let item: AVPlayerItem
        if let file = renderedFile {
            item = AVPlayerItem(url: file.url)
            objc_setAssociatedObject(item, Unmanaged.passUnretained(Self.lifetimeKey).toOpaque(),
                                     file, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        } else {
            item = AVPlayerItem(asset: composition)
        }
        item.audioTimePitchAlgorithm = .spectral
        return item
    }

    public func phase(at positionMs: Double) -> TimelineSpan.Kind? {
        spans.first(where: { $0.contains(positionMs) })?.kind
            ?? (positionMs >= durationMs ? spans.last?.kind : nil)
    }
}

/// Prepares a single local audio file per recipe. No stage owns a timer or player.
public actor PreparedItemBuilder {
    private let provider: AudioAssetProvider
    private let silenceURL: URL
    private let renderedDirectory: URL
    private var cache: [String: PreparedLearningItem] = [:]
    private var recentKeys: [String] = []

    public init(provider: AudioAssetProvider, root: URL) throws {
        self.provider = provider
        renderedDirectory = root.appendingPathComponent("native-learning-audio/rendered", isDirectory: true)
        try FileManager.default.createDirectory(at: renderedDirectory, withIntermediateDirectories: true)
        silenceURL = root.appendingPathComponent("native-learning-audio/silence-5s-v1.wav")
        if !FileManager.default.fileExists(atPath: silenceURL.path) {
            try FileManager.default.createDirectory(at: silenceURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Self.makeSilenceWAV(seconds: 5).write(to: silenceURL, options: .atomic)
        }
    }

    public func build(entry: LearningEntry, assets: [String: AudioAssetDescriptor],
                      settings: PlaybackSettings, includeTrailingGap: Bool = true) async throws -> PreparedLearningItem {
        try settings.validate()
        var sources: [(TimelineSpan.Kind, URL)] = []
        // Resolve concurrently; task deduplication is owned by the provider.
        let wordId = settings.contentMode == .example ? nil : entry.wordAssetId(accent: settings.accent)
        let exampleId = settings.contentMode == .word ? nil : entry.exampleAssetId
        async let word = resolve(wordId, assets: assets)
        async let example = resolve(exampleId, assets: assets)
        let (wordURL, exampleURL) = try await (word, example)
        if let wordURL { sources.append((.word, wordURL)) }
        if let exampleURL { sources.append((.example, exampleURL)) }
        guard !sources.isEmpty else {
            throw LearningAudioError("NO_PLAYABLE_AUDIO", "当前词没有所选播放内容的音频")
        }
        struct Recipe: Encodable {
            let entry: LearningEntry
            let settings: PlaybackSettings
            let sources: [String]
            let trailingGap: Bool
        }
        let sourceVersions = try sources.map { source -> String in
            let info = try source.1.resourceValues(forKeys: [.contentModificationDateKey, .fileSizeKey])
            return source.1.path + ":" + String(info.fileSize ?? 0) + ":"
                + String(info.contentModificationDate?.timeIntervalSince1970 ?? 0)
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let data = try encoder.encode(Recipe(entry: entry, settings: settings, sources: sourceVersions,
                                             trailingGap: includeTrailingGap))
        let key = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        if let cached = cache[key], let url = cached.playbackURL,
           FileManager.default.fileExists(atPath: url.path) {
            recentKeys.removeAll { $0 == key }; recentKeys.append(key)
            return cached
        }
        let composition = AVMutableComposition()
        guard let output = composition.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid) else {
            throw LearningAudioError("COMPOSITION_FAILED", "无法创建组合音轨")
        }
        var spans: [TimelineSpan] = []
        var cursor = CMTime.zero

        func insert(_ url: URL, kind: TimelineSpan.Kind, duration: CMTime? = nil) async throws {
            let asset = AVURLAsset(url: url)
            guard let track = try await asset.loadTracks(withMediaType: .audio).first else {
                throw LearningAudioError("UNSUPPORTED_AUDIO", "文件中没有可读取的音轨")
            }
            let sourceRange = try await track.load(.timeRange)
            guard sourceRange.duration.isNumeric, sourceRange.duration.seconds > 0 else {
                throw LearningAudioError("UNSUPPORTED_AUDIO", "音频时长无效")
            }
            let sourceDuration = kind == .gap ? (duration ?? sourceRange.duration) : sourceRange.duration
            try output.insertTimeRange(CMTimeRange(start: sourceRange.start, duration: sourceDuration), of: track, at: cursor)
            let actualDuration = duration ?? CMTimeMultiplyByFloat64(sourceDuration, multiplier: 1 / settings.speechRate)
            if kind != .gap {
                output.scaleTimeRange(CMTimeRange(start: cursor, duration: sourceDuration), toDuration: actualDuration)
            }
            let end = CMTimeAdd(cursor, actualDuration)
            spans.append(TimelineSpan(kind: kind, startMs: cursor.seconds * 1000, endMs: end.seconds * 1000))
            cursor = end
        }

        for _ in 0..<(settings.repeatCount ?? 1) {
            for (index, source) in sources.enumerated() {
                try Task.checkCancellation()
                if index > 0 {
                    try await insert(silenceURL, kind: .gap,
                        duration: CMTime(value: Int64(settings.wordExampleGapMs ?? 1000), timescale: 1000))
                }
                try await insert(source.1, kind: source.0)
            }
            if includeTrailingGap {
                try await insert(silenceURL, kind: .gap,
                    duration: CMTime(value: Int64(settings.itemGapMs), timescale: 1000))
            }
        }
        guard let frozen = composition.copy() as? AVComposition else {
            throw LearningAudioError("COMPOSITION_FAILED", "无法冻结组合时间轴")
        }
        try Task.checkCancellation()
        let file = RenderedAudioFile(url: renderedDirectory.appendingPathComponent(UUID().uuidString + ".m4a"))
        guard let exporter = AVAssetExportSession(asset: frozen, presetName: AVAssetExportPresetAppleM4A) else {
            throw LearningAudioError("COMPOSITION_EXPORT_FAILED", "无法准备本地播放文件")
        }
        exporter.outputURL = file.url
        exporter.outputFileType = .m4a
        exporter.audioTimePitchAlgorithm = .spectral
        exporter.timeRange = CMTimeRange(start: .zero, duration: frozen.duration)
        exporter.shouldOptimizeForNetworkUse = false
        let export = CancellableAudioExport(exporter)
        try await withTaskCancellationHandler(operation: {
            try Task.checkCancellation()
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                export.session.exportAsynchronously {
                    if export.session.status == .completed { continuation.resume() }
                    else if export.session.status == .cancelled { continuation.resume(throwing: CancellationError()) }
                    else {
                        continuation.resume(throwing: LearningAudioError("COMPOSITION_EXPORT_FAILED",
                            export.session.error?.localizedDescription ?? "本地播放文件准备失败"))
                    }
                }
            }
        }, onCancel: { export.session.cancelExport() })
        try Task.checkCancellation()
        let duration = try await AVURLAsset(url: file.url).load(.duration)
        guard duration.isNumeric, duration.seconds > 0, duration.seconds.isFinite else {
            throw LearningAudioError("COMPOSITION_EXPORT_FAILED", "本地播放文件时长无效")
        }
        let prepared = PreparedLearningItem(entry: entry, settings: settings, composition: frozen,
            spans: spans, sourceURLs: sources.map(\.1) + [silenceURL, file.url],
            renderedFile: file, durationMs: duration.seconds * 1000)
        cache[key] = prepared
        recentKeys.removeAll { $0 == key }; recentKeys.append(key)
        while recentKeys.count > 6 { cache.removeValue(forKey: recentKeys.removeFirst()) }
        return prepared
    }

    /// Continuous listening pack: play the whole local file without word/gap/example baking.
    public func buildContinuous(entry: LearningEntry, assets: [String: AudioAssetDescriptor],
                                settings: PlaybackSettings, mediaAssetId: String) async throws -> PreparedLearningItem {
        try settings.validate()
        guard let asset = assets[mediaAssetId] else {
            throw LearningAudioError("INVALID_MANIFEST", "音频来源未登记")
        }
        let url = try await provider.resolve(asset)
        let source = AVURLAsset(url: url)
        guard let track = try await source.loadTracks(withMediaType: .audio).first else {
            throw LearningAudioError("UNSUPPORTED_AUDIO", "文件中没有可读取的音轨")
        }
        let sourceRange = try await track.load(.timeRange)
        guard sourceRange.duration.isNumeric, sourceRange.duration.seconds > 0 else {
            throw LearningAudioError("UNSUPPORTED_AUDIO", "音频时长无效")
        }
        let composition = AVMutableComposition()
        guard let output = composition.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid) else {
            throw LearningAudioError("COMPOSITION_FAILED", "无法创建组合音轨")
        }
        try output.insertTimeRange(sourceRange, of: track, at: .zero)
        guard let frozen = composition.copy() as? AVComposition else {
            throw LearningAudioError("COMPOSITION_FAILED", "无法冻结组合时间轴")
        }
        let durationMs = sourceRange.duration.seconds * 1000
        return PreparedLearningItem(
            entry: entry,
            settings: settings,
            composition: frozen,
            spans: [TimelineSpan(kind: .example, startMs: 0, endMs: durationMs)],
            sourceURLs: [url],
        )
    }

    private func resolve(_ id: String?, assets: [String: AudioAssetDescriptor]) async throws -> URL? {
        guard let id else { return nil }
        guard let asset = assets[id] else {
            throw LearningAudioError("INVALID_MANIFEST", "音频来源未登记")
        }
        return try await provider.resolve(asset)
    }

    public static func makeSilenceWAV(seconds: Int) -> Data {
        let byteCount = max(0, seconds) * 48000 * 2
        var data = Data()
        func string(_ value: String) { data.append(contentsOf: value.utf8) }
        func number<T: FixedWidthInteger>(_ value: T) {
            var little = value.littleEndian
            withUnsafeBytes(of: &little) { data.append(contentsOf: $0) }
        }
        string("RIFF"); number(UInt32(36 + byteCount)); string("WAVEfmt ")
        number(UInt32(16)); number(UInt16(1)); number(UInt16(1))
        number(UInt32(48000)); number(UInt32(96000)); number(UInt16(2)); number(UInt16(16))
        string("data"); number(UInt32(byteCount))
        data.append(Data(count: byteCount))
        return data
    }
}
