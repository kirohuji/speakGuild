import Foundation

public struct LearningAudioError: LocalizedError, Sendable {
    public let code: String
    public let message: String
    public var errorDescription: String? { message }

    public init(_ code: String, _ message: String) {
        self.code = code
        self.message = message
    }
}

public struct PlaybackSettings: Codable, Equatable, Sendable {
    public enum ContentMode: String, Codable, Sendable { case word, wordExample, example }
    public enum LoopMode: String, Codable, Sendable { case off, item, all }
    public enum Accent: String, Codable, Sendable { case us, uk }

    public var contentMode: ContentMode
    public var loopMode: LoopMode
    public var speechRate: Double
    public var itemGapMs: Int
    public var accent: Accent
    public var repeatCount: Int?
    public var autoNext: Bool?
    public var wordExampleGapMs: Int?

    public init(
        contentMode: ContentMode = .wordExample, loopMode: LoopMode = .off,
        speechRate: Double = 1, itemGapMs: Int = 2000, accent: Accent = .us,
        repeatCount: Int? = nil, autoNext: Bool? = nil, wordExampleGapMs: Int? = nil
    ) {
        self.contentMode = contentMode
        self.loopMode = loopMode
        self.speechRate = speechRate
        self.itemGapMs = itemGapMs
        self.accent = accent
        self.repeatCount = repeatCount
        self.autoNext = autoNext
        self.wordExampleGapMs = wordExampleGapMs
    }

    public func validate() throws {
        guard [0.75, 1, 1.25, 1.5].contains(speechRate),
              [1000, 2000, 3000, 5000].contains(itemGapMs),
              [1, 2, 3].contains(repeatCount ?? 1),
              [1000, 2000, 3000, 5000].contains(wordExampleGapMs ?? 1000) else {
            throw LearningAudioError("INVALID_SETTINGS", "不支持的语速或停顿时长")
        }
    }

    public func successor(of index: Int, count: Int) -> Int? {
        guard count > 0, index >= 0, index < count else { return nil }
        switch loopMode {
        case .item: return index
        case .all: return autoNext == false ? nil : (index + 1) % count
        case .off: return autoNext == false ? nil : (index + 1 < count ? index + 1 : nil)
        }
    }
}

public struct AudioAssetDescriptor: Codable, Equatable, Sendable {
    public struct ArchiveSource: Codable, Equatable, Sendable {
        public let archiveRelativePath: String
        public let entryPath: String
        public init(archiveRelativePath: String, entryPath: String) {
            self.archiveRelativePath = archiveRelativePath
            self.entryPath = entryPath
        }
    }

    public let id: String
    public let revision: String
    public let sha256: String?
    public let fileExtension: String?
    public let localRelativePath: String?
    public let archive: ArchiveSource?

    public init(
        id: String, revision: String = "1", sha256: String? = nil,
        fileExtension: String? = nil, localRelativePath: String? = nil,
        archive: ArchiveSource? = nil
    ) {
        self.id = id
        self.revision = revision
        self.sha256 = sha256
        self.fileExtension = fileExtension
        self.localRelativePath = localRelativePath
        self.archive = archive
    }
}

public struct LearningEntry: Codable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let meaning: String?
    public let exampleText: String?
    public let wordUsAssetId: String?
    public let wordUkAssetId: String?
    public let exampleAssetId: String?

    public init(
        id: String, title: String, meaning: String? = nil, exampleText: String? = nil,
        wordUsAssetId: String? = nil, wordUkAssetId: String? = nil, exampleAssetId: String? = nil
    ) {
        self.id = id
        self.title = title
        self.meaning = meaning
        self.exampleText = exampleText
        self.wordUsAssetId = wordUsAssetId
        self.wordUkAssetId = wordUkAssetId
        self.exampleAssetId = exampleAssetId
    }

    public func wordAssetId(accent: PlaybackSettings.Accent) -> String? {
        accent == .us ? (wordUsAssetId ?? wordUkAssetId) : (wordUkAssetId ?? wordUsAssetId)
    }

    public func requiredAssetIds(settings: PlaybackSettings) -> [String] {
        var ids: [String] = []
        if settings.contentMode != .example, let word = wordAssetId(accent: settings.accent) {
            ids.append(word)
        }
        if settings.contentMode != .word, let exampleAssetId { ids.append(exampleAssetId) }
        return ids
    }
}

public struct LearningManifest: Codable, Sendable {
    public let version: Int
    public let id: String
    public let ownerId: String
    public let title: String
    public let entries: [LearningEntry]
    public let assets: [String: AudioAssetDescriptor]

    public init(
        id: String, ownerId: String, title: String, entries: [LearningEntry],
        assets: [String: AudioAssetDescriptor]
    ) {
        version = 1
        self.id = id
        self.ownerId = ownerId
        self.title = title
        self.entries = entries
        self.assets = assets
    }

    public func validate() throws {
        guard version == 1, !id.isEmpty, !ownerId.isEmpty, !entries.isEmpty,
              entries.count <= 100_000,
              Set(entries.map(\.id)).count == entries.count,
              entries.allSatisfy({ !$0.id.isEmpty && !$0.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty })
        else { throw LearningAudioError("INVALID_MANIFEST", "收听清单为空、版本不支持或包含重复词条") }
        for entry in entries {
            for id in [entry.wordUsAssetId, entry.wordUkAssetId, entry.exampleAssetId].compactMap({ $0 }) {
                guard let asset = assets[id], asset.id == id else {
                    throw LearningAudioError("INVALID_MANIFEST", "清单缺少音频来源：" + id)
                }
            }
        }
    }
}

public struct TimelineSpan: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable { case word, example, gap }
    public let kind: Kind
    public let startMs: Double
    public let endMs: Double

    public init(kind: Kind, startMs: Double, endMs: Double) {
        self.kind = kind
        self.startMs = startMs
        self.endMs = endMs
    }

    public func contains(_ positionMs: Double) -> Bool {
        positionMs >= startMs && positionMs < endMs
    }
}
