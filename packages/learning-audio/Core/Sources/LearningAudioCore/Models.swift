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

public enum LearningManifestMode: String, Codable, Sendable {
    case notebook
    case continuous
}

public struct PlaybackCue: Codable, Equatable, Sendable {
    public let startMs: Double
    public let endMs: Double
    public let text: String
    public let translation: String?

    public init(startMs: Double, endMs: Double, text: String, translation: String? = nil) {
        self.startMs = startMs
        self.endMs = endMs
        self.text = text
        self.translation = translation
    }

    public func contains(_ positionMs: Double) -> Bool {
        positionMs >= startMs && positionMs < endMs
    }
}

public struct LearningManifest: Codable, Sendable {
    public let version: Int
    public let id: String
    public let ownerId: String
    public let title: String
    public let mode: LearningManifestMode
    public let cues: [PlaybackCue]
    public let entries: [LearningEntry]
    public let assets: [String: AudioAssetDescriptor]

    public init(
        id: String, ownerId: String, title: String, entries: [LearningEntry],
        assets: [String: AudioAssetDescriptor],
        mode: LearningManifestMode = .notebook,
        cues: [PlaybackCue] = []
    ) {
        version = 1
        self.id = id
        self.ownerId = ownerId
        self.title = title
        self.mode = mode
        self.cues = cues
        self.entries = entries
        self.assets = assets
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        version = try container.decode(Int.self, forKey: .version)
        id = try container.decode(String.self, forKey: .id)
        ownerId = try container.decode(String.self, forKey: .ownerId)
        title = try container.decode(String.self, forKey: .title)
        mode = try container.decodeIfPresent(LearningManifestMode.self, forKey: .mode) ?? .notebook
        cues = try container.decodeIfPresent([PlaybackCue].self, forKey: .cues) ?? []
        entries = try container.decode([LearningEntry].self, forKey: .entries)
        assets = try container.decode([String: AudioAssetDescriptor].self, forKey: .assets)
    }

    public var isContinuous: Bool { mode == .continuous }

    public func validate() throws {
        guard version == 1, !id.isEmpty, !ownerId.isEmpty, !entries.isEmpty,
              entries.count <= 100_000,
              Set(entries.map(\.id)).count == entries.count,
              entries.allSatisfy({ !$0.id.isEmpty && !$0.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty })
        else { throw LearningAudioError("INVALID_MANIFEST", "收听清单为空、版本不支持或包含重复词条") }
        if isContinuous {
            guard entries.count == 1 else {
                throw LearningAudioError("INVALID_MANIFEST", "连续听力清单只能包含一个篇章条目")
            }
            let entry = entries[0]
            let mediaId = entry.exampleAssetId ?? entry.wordUsAssetId ?? entry.wordUkAssetId
            guard let mediaId, let asset = assets[mediaId], asset.id == mediaId else {
                throw LearningAudioError("INVALID_MANIFEST", "连续听力清单缺少音频来源")
            }
            for cue in cues {
                guard cue.endMs >= cue.startMs, !cue.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                    throw LearningAudioError("INVALID_MANIFEST", "连续听力句子时间轴无效")
                }
            }
            return
        }
        for entry in entries {
            for id in [entry.wordUsAssetId, entry.wordUkAssetId, entry.exampleAssetId].compactMap({ $0 }) {
                guard let asset = assets[id], asset.id == id else {
                    throw LearningAudioError("INVALID_MANIFEST", "清单缺少音频来源：" + id)
                }
            }
        }
    }

    public func continuousMediaAssetId() -> String? {
        guard isContinuous, let entry = entries.first else { return nil }
        return entry.exampleAssetId ?? entry.wordUsAssetId ?? entry.wordUkAssetId
    }

    public func cueIndex(at positionMs: Double) -> Int? {
        guard !cues.isEmpty else { return nil }
        if let exact = cues.firstIndex(where: { $0.contains(positionMs) }) { return exact }
        for index in stride(from: cues.count - 1, through: 0, by: -1) {
            if cues[index].startMs <= positionMs { return index }
        }
        return 0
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
