import Foundation
import CryptoKit
import ZIPFoundation

public struct AssetReceipt: Codable, Sendable {
    public let assetId: String
    public let revision: String
    public let relativePath: String
    public let sha256: String
}

/// Owns materialization, never playback. The same task is shared by prefetch and play.
public actor AudioAssetProvider {
    public let root: URL
    // ZIPFoundation reads entries from disk. Keep one archive file handle,
    // never the full ZIP bytes, and release it when another pack is requested.
    private var openedArchive: (path: String, archive: Archive)?
    private struct Pending { let id: UUID; let task: Task<URL, Error> }
    private var inFlight: [String: Pending] = [:]
    private var verified: [String: URL] = [:]
    private var leaseId: String?
    private var leasedPaths = Set<String>()

    public init(root: URL) {
        self.root = root.standardizedFileURL.resolvingSymlinksInPath()
    }

    public static func containedURL(root: URL, relativePath: String) throws -> URL {
        guard !relativePath.isEmpty, !relativePath.hasPrefix("/"),
              !relativePath.contains("://") else {
            throw LearningAudioError("INVALID_PATH", "资源路径必须相对于应用数据目录")
        }
        let base = root.standardizedFileURL.resolvingSymlinksInPath()
        var url = base
        for component in relativePath.split(separator: "/") {
            guard component != ".." else { throw LearningAudioError("INVALID_PATH", "资源路径超出应用数据目录") }
            url = url.appendingPathComponent(String(component)).standardizedFileURL.resolvingSymlinksInPath()
            guard url.path.hasPrefix(base.path + "/") else {
                throw LearningAudioError("INVALID_PATH", "资源路径超出应用数据目录")
            }
        }
        return url
    }

    public func resolve(_ asset: AudioAssetDescriptor) async throws -> URL {
        let key = asset.id + ":" + asset.revision
        if let url = verified[key], FileManager.default.fileExists(atPath: url.path) { return url }
        if let pending = inFlight[key] { return try await pending.task.value }
        let task = Task { try await materialize(asset) }
        let token = UUID()
        inFlight[key] = Pending(id: token, task: task)
        do {
            let url = try await task.value
            try protect(url)
            verified[key] = url
            if inFlight[key]?.id == token { inFlight[key] = nil }
            return url
        } catch {
            if inFlight[key]?.id == token { inFlight[key] = nil }
            throw error
        }
    }

    public func cancel() {
        inFlight.values.forEach { $0.task.cancel() }
        inFlight.removeAll()
        openedArchive = nil
    }

    public func cancelUnneeded(keeping keys: Set<String>) {
        for (key, pending) in inFlight where !keys.contains(key) {
            pending.task.cancel()
            if inFlight[key]?.id == pending.id { inFlight[key] = nil }
        }
    }

    public func writeLease(id: String, assets: [AudioAssetDescriptor]) throws {
        let paths = Set(assets.flatMap { asset -> [String] in
            var result: [String] = []
            if let path = asset.localRelativePath { result.append(path) }
            if let archive = asset.archive { result.append(archive.archiveRelativePath) }
            return result
        })
        leaseId = id
        leasedPaths.formUnion(paths)
        try persistLease()
    }

    private func protect(_ url: URL) throws {
        guard leaseId != nil else { return }
        let path = String(url.path.dropFirst(root.path.count + 1))
        if leasedPaths.insert(path).inserted { try persistLease() }
    }

    private func persistLease() throws {
        guard let leaseId else { return }
        let directory = root.appendingPathComponent("native-learning-audio/leases", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let data = try JSONEncoder().encode(Array(leasedPaths).sorted())
        try data.write(to: directory.appendingPathComponent(Self.safeKey(leaseId) + ".json"), options: .atomic)
    }

    public func removeLease(id: String) {
        if leaseId == id { leaseId = nil; leasedPaths.removeAll() }
        try? FileManager.default.removeItem(
            at: root.appendingPathComponent("native-learning-audio/leases/" + Self.safeKey(id) + ".json")
        )
    }

    public static func isLeased(root: URL, relativePath: String) -> Bool {
        let directory = root.appendingPathComponent("native-learning-audio/leases")
        let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        return files.contains { file in
            guard let data = try? Data(contentsOf: file),
                  let paths = try? JSONDecoder().decode([String].self, from: data) else { return false }
            return relativePath.hasSuffix("/") ? paths.contains(where: { $0.hasPrefix(relativePath) }) : paths.contains(relativePath)
        }
    }

    private func materialize(_ asset: AudioAssetDescriptor) async throws -> URL {
        try Task.checkCancellation()
        if let path = asset.localRelativePath {
            let url = try Self.containedURL(root: root, relativePath: path)
            if FileManager.default.fileExists(atPath: url.path) {
                do { _ = try Self.digest(url, expected: asset.sha256); return url }
                catch { /* The retained ZIP can repair a stale local file. */ }
            }
        }
        if let receipt = try? readReceipt(asset) {
            let url = try Self.containedURL(root: root, relativePath: receipt.relativePath)
            if FileManager.default.fileExists(atPath: url.path),
               (try? Self.digest(url, expected: asset.sha256 ?? receipt.sha256)) != nil { return url }
        }

        let workDirectory = root.appendingPathComponent("native-learning-audio/work", isDirectory: true)
        try FileManager.default.createDirectory(at: workDirectory, withIntermediateDirectories: true)
        let temporary = workDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: temporary) }

        if let source = asset.archive {
            let archiveURL = try Self.containedURL(root: root, relativePath: source.archiveRelativePath)
            guard FileManager.default.fileExists(atPath: archiveURL.path) else {
                throw LearningAudioError("ASSET_ARCHIVE_MISSING", "本地学习包文件不存在，请重新下载该学习包")
            }
            let sourcePath = source.entryPath.replacingOccurrences(of: "\\", with: "/")
            guard !sourcePath.hasPrefix("/"), !sourcePath.split(separator: "/").contains("..") else {
                throw LearningAudioError("INVALID_PATH", "ZIP 条目路径无效")
            }
            if openedArchive?.path != archiveURL.path {
                openedArchive = (archiveURL.path, try Archive(url: archiveURL, accessMode: .read))
            }
            guard let archive = openedArchive?.archive,
                  let entry = archive[sourcePath], entry.type == .file else {
                throw LearningAudioError("ASSET_MISSING", "本地学习包缺少指定音频，请重新下载该学习包")
            }
            _ = try archive.extract(entry, to: temporary)
            try Task.checkCancellation()
            return try commit(temporary, asset: asset, extensionHint: URL(fileURLWithPath: sourcePath).pathExtension)
        }
        throw LearningAudioError("ASSET_MISSING", "未找到本地音频或离线包索引，请先下载对应学习包")
    }

    private func commit(_ source: URL, asset: AudioAssetDescriptor, extensionHint: String) throws -> URL {
        let digest = try Self.digest(source, expected: asset.sha256)
        let rawExtension = asset.fileExtension ?? extensionHint
        let ext = ["mp3", "m4a", "aac", "wav", "caf", "mp4"].contains(rawExtension.lowercased()) ? rawExtension.lowercased() : "mp3"
        let relative = "offline-assets/" + digest + "." + ext
        let destination = try Self.containedURL(root: root, relativePath: relative)
        try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        if FileManager.default.fileExists(atPath: destination.path),
           (try? Self.digest(destination, expected: digest)) == nil {
            _ = try FileManager.default.replaceItemAt(destination, withItemAt: source)
        } else if !FileManager.default.fileExists(atPath: destination.path) {
            do { try FileManager.default.moveItem(at: source, to: destination) }
            catch {
                // A concurrent consumer may have atomically installed identical bytes.
                guard FileManager.default.fileExists(atPath: destination.path),
                      (try? Self.digest(destination, expected: digest)) != nil else { throw error }
            }
        }
        let receipt = AssetReceipt(assetId: asset.id, revision: asset.revision, relativePath: relative, sha256: digest)
        let url = receiptURL(asset)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(receipt).write(to: url, options: .atomic)
        return destination
    }

    private func receiptURL(_ asset: AudioAssetDescriptor) -> URL {
        root.appendingPathComponent("native-learning-audio/receipts/" + Self.safeKey(asset.id + ":" + asset.revision) + ".json")
    }

    private func readReceipt(_ asset: AudioAssetDescriptor) throws -> AssetReceipt {
        try JSONDecoder().decode(AssetReceipt.self, from: Data(contentsOf: receiptURL(asset)))
    }

    public static func safeKey(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private static func digest(_ url: URL, expected: String?) throws -> String {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var hash = SHA256()
        while let data = try handle.read(upToCount: 128 * 1024), !data.isEmpty { hash.update(data: data) }
        let value = hash.finalize().map { String(format: "%02x", $0) }.joined()
        if let expected, value != expected.lowercased() {
            throw LearningAudioError("ASSET_HASH_MISMATCH", "音频校验失败")
        }
        return value
    }
}
