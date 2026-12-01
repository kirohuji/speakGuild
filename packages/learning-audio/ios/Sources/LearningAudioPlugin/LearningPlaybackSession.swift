import Foundation
import AVFoundation
import MediaPlayer
import UIKit
import LearningAudioCore

@MainActor
final class LearningPlaybackSession {
    static let shared = LearningPlaybackSession()
    let engineId = UUID().uuidString
    var onSnapshot: (([String: Any]) -> Void)?
    private let player = AVQueuePlayer()
    private let root = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    private var manifest: LearningManifest?
    private var manifestPath: String?
    private var sessionId: String?
    private var settings = PlaybackSettings()
    private var desiredSettings = PlaybackSettings()
    private var desiredPlaying = false
    private var status = "idle"
    private var reason: String?
    private var failure: LearningAudioError?
    private var seq = 0
    private var revision = 0
    private var settingsRevision = 0
    private var provider: AudioAssetProvider?
    private var builder: PreparedItemBuilder?
    private var fillTask: Task<Void, Never>?
    private var prefetchTask: Task<Void, Never>?
    private var cleanupTask: Task<Void, Never>?
    private var retiredResources: [(provider: AudioAssetProvider, sessionId: String)] = []
    private var observations: [NSKeyValueObservation] = []
    private var notificationTokens: [NSObjectProtocol] = []
    private var remoteTargets: [(MPRemoteCommand, Any)] = []
    private var progressToken: Any?
    private var lastRun: Run?
    private var runs: [ObjectIdentifier: Run] = [:]
    private var nextIndex = 0
    private var lastPositionMs: Double = 0
    private var seekRevision = 0
    private var seekInProgress = false
    private var interrupted = false
    private var lastNowPlayingKey: String?
    // iOS 16+ publishes elapsed/rate directly from AVPlayer's timebase. Never
    // write a second elapsed/rate dictionary while automatic publishing is on.
    private var systemNowPlayingSession: AnyObject?
    private var activatingNowPlayingSession = false
    private var nowPlayingTransport: AVPlayer?
    private var currentItemObservation: NSKeyValueObservation?
    private(set) var manualNowPlayingWriteCount = 0
    private var replacingCurrent = false
    private var completedRunId: String?
    private var sleepDeadline: Date?
    private var sleepDeadlineContinuous: TimeInterval?
    private var sleepTimer: Timer?
    private var lastCheckpointUptime: TimeInterval = 0
    private var cachedCommands: [String: [String: Any]] = [:]
    private var commandOrder: [String] = []
    private var loadRequestId: String?
    private var restorePositionMs: Double?
    private var previewPlayer: AVPlayer?
    private var previewPrepared: PreparedLearningItem?
    private var previewAssetId: String?
    private var previewTask: Task<Void, Never>?
    private var previewObservations: [NSKeyValueObservation] = []
    private var previewRevision = 0
    private var previewResumeMain = false
    private var previewWantedPlaying = false
    private var previewMainStatus = "paused"

    private struct Run {
        let id: String
        let index: Int
        let prepared: PreparedLearningItem
        let item: AVPlayerItem
    }

    private struct Bookmark: Codable {
        let manifestId: String
        let ownerId: String
        let entryId: String
        let settings: PlaybackSettings
        let pendingSettings: PlaybackSettings?
        let positionMs: Double
    }

    private init() {
        // Leases from a previous process cannot own a live AVPlayerItem.
        try? FileManager.default.removeItem(at: root.appendingPathComponent("native-learning-audio/leases"))
        // No file from a previous process can still belong to a live player.
        try? FileManager.default.removeItem(at: root.appendingPathComponent("native-learning-audio/rendered"))
        // Retain the finished item until the next one is ready. Automatic Now
        // Playing must not observe an empty player at the end or during a load.
        player.actionAtItemEnd = .pause
        player.automaticallyWaitsToMinimizeStalling = true
        observations.append(player.observe(\.currentItem, options: [.new]) { [weak self] _, _ in
            Task { @MainActor in self?.currentItemChanged() }
        })
        observations.append(player.observe(\.timeControlStatus, options: [.new]) { [weak self] _, _ in
            Task { @MainActor in self?.transportChanged() }
        })
        progressToken = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.25, preferredTimescale: 600),
                                                       queue: .main) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.manifest != nil else { return }
                // Progress never writes Now Playing and never drives the queue.
                if UIApplication.shared.applicationState == .active { self.emit() }
                if ProcessInfo.processInfo.systemUptime - self.lastCheckpointUptime >= 5 { self.saveBookmark() }
            }
        }
        notificationTokens.append(NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime, object: nil, queue: .main
        ) { [weak self] note in
            guard let item = note.object as? AVPlayerItem else { return }
            Task { @MainActor in self?.itemEnded(item) }
        })
        notificationTokens.append(NotificationCenter.default.addObserver(
            forName: .AVPlayerItemFailedToPlayToEndTime, object: nil, queue: .main
        ) { [weak self] note in
            guard let item = note.object as? AVPlayerItem else { return }
            Task { @MainActor in
                guard let self else { return }
                if self.previewPlayer?.currentItem === item {
                    self.clearPreview()
                    self.fail(LearningAudioError("PLAYBACK_FAILED", "例句播放失败"))
                    return
                }
                guard self.player.currentItem === item else { return }
                self.fail(LearningAudioError("PLAYBACK_FAILED", "当前组合播放失败"))
            }
        })
        notificationTokens.append(NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
        ) { [weak self] note in
            let type = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            let options = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
            Task { @MainActor in self?.handleInterruption(type: type, options: options) }
        })
        notificationTokens.append(NotificationCenter.default.addObserver(
            forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main
        ) { [weak self] note in
            let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
            Task { @MainActor in
                if raw == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue { self?.pause(reason: "headphonesDisconnected") }
            }
        })
        for name in [UIApplication.didEnterBackgroundNotification, UIApplication.willEnterForegroundNotification] {
            notificationTokens.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in
                    guard let self else { return }
                    if !self.checkSleep() { self.saveBookmark(); self.emit() }
                }
            })
        }
        notificationTokens.append(NotificationCenter.default.addObserver(
            forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                guard let self, let run = self.lastRun else { return }
                self.pause(reason: "mediaServicesReset")
                self.select(index: run.index, positionMs: self.positionMs)
            }
        })
    }

    func load(path: String, initialSettings: PlaybackSettings, startItemId: String?, requestId: String,
              fallbackStartItemId: String? = nil) async throws -> [String: Any] {
        if loadRequestId == requestId, manifest != nil { return snapshot() }
        try initialSettings.validate()
        revision += 1
        let ticket = revision
        let url = try AudioAssetProvider.containedURL(root: root, relativePath: path)
        let decoded = try await Task.detached {
            let data = try Data(contentsOf: url)
            guard data.count <= 32 * 1024 * 1024 else { throw LearningAudioError("INVALID_MANIFEST", "收听清单过大") }
            let result = try JSONDecoder().decode(LearningManifest.self, from: data)
            try result.validate()
            return result
        }.value
        guard ticket == revision else { throw LearningAudioError("STALE_COMMAND", "已有更新的会话操作") }
        if manifest?.id == decoded.id, manifest?.ownerId == decoded.ownerId {
            loadRequestId = requestId
            return snapshot()
        }
        teardown(clearCard: false)
        let setupTicket = revision
        manifest = decoded
        manifestPath = path
        sessionId = UUID().uuidString
        loadRequestId = requestId
        settings = initialSettings
        desiredSettings = initialSettings
        nextIndex = (startItemId ?? fallbackStartItemId).flatMap { id in decoded.entries.firstIndex(where: { $0.id == id }) } ?? 0
        if startItemId == nil, let saved = readBookmark(), saved.manifestId == decoded.id,
           saved.ownerId == decoded.ownerId, let index = decoded.entries.firstIndex(where: { $0.id == saved.entryId }) {
            settings = saved.settings
            desiredSettings = saved.pendingSettings ?? saved.settings
            nextIndex = index
            restorePositionMs = max(0, saved.positionMs)
        }
        let assets = AudioAssetProvider(root: root)
        provider = assets
        builder = try PreparedItemBuilder(provider: assets, root: root)
        try await assets.writeLease(id: sessionId!, assets: Array(decoded.assets.values))
        guard setupTicket == revision else { throw LearningAudioError("STALE_COMMAND", "已有更新的会话操作") }
        status = "preparing"
        failure = nil
        desiredPlaying = false
        emit()
        scheduleFill()
        return snapshot()
    }

    func command(requestId: String, expectedSessionId: String, action: [String: Any]) throws -> [String: Any] {
        if let result = cachedCommands[requestId] { return result }
        guard expectedSessionId == sessionId, manifest != nil else {
            throw LearningAudioError("STALE_SESSION", "收听会话已变化")
        }
        guard let type = action["type"] as? String else { throw LearningAudioError("INVALID_COMMAND", "缺少操作类型") }
        if checkSleep() { return snapshot() }
        switch type {
        case "play": try play()
        case "pause": pause(reason: "user")
        case "previewExample":
            guard let assetId = action["assetId"] as? String, manifest?.assets[assetId] != nil else {
                throw LearningAudioError("INVALID_COMMAND", "例句音频不在当前清单中")
            }
            previewExample(assetId: assetId)
        case "cancelPreview": finishPreview(resumeMain: false)
        case "nextItem":
            let index = replacingCurrent ? nextIndex : (lastRun?.index ?? nextIndex)
            if let manifest, index + 1 < manifest.entries.count { select(index: index + 1) }
        case "previousItem":
            select(index: max(0, (replacingCurrent ? nextIndex : (lastRun?.index ?? nextIndex)) - 1))
        case "replayItem":
            desiredPlaying = true
            select(index: lastRun?.index ?? nextIndex)
        case "selectItem":
            guard let id = action["itemId"] as? String,
                  let index = manifest?.entries.firstIndex(where: { $0.id == id }) else {
                throw LearningAudioError("INVALID_COMMAND", "词条不在当前队列中")
            }
            select(index: index)
        case "seek":
            guard let run = lastRun, action["runId"] as? String == run.id,
                  let position = action["positionMs"] as? Double, position.isFinite else {
                throw LearningAudioError("STALE_COMMAND", "定位目标已经变化")
            }
            seek(positionMs: position, run: run)
        case "updateSettings":
            guard let patch = action["settings"] as? [String: Any] else {
                throw LearningAudioError("INVALID_SETTINGS", "缺少播放设置")
            }
            let oldData = try JSONEncoder().encode(desiredSettings)
            var values = try JSONSerialization.jsonObject(with: oldData) as! [String: Any]
            for (key, value) in patch { values[key] = value }
            let updated = try JSONDecoder().decode(PlaybackSettings.self, from: JSONSerialization.data(withJSONObject: values))
            try updated.validate()
            desiredSettings = updated
            discardFuture()
            saveBookmark()
            emit()
        case "setSleepTimer":
            guard let minutes = action["minutes"] as? Int, [0, 15, 30, 60].contains(minutes) else {
                throw LearningAudioError("INVALID_COMMAND", "不支持的睡眠时长")
            }
            sleepTimer?.invalidate()
            sleepDeadline = minutes == 0 ? nil : Date().addingTimeInterval(Double(minutes) * 60)
            sleepDeadlineContinuous = minutes == 0 ? nil : Self.continuousTime() + Double(minutes) * 60
            if minutes > 0 {
                sleepTimer = Timer.scheduledTimer(withTimeInterval: Double(minutes) * 60, repeats: false) { [weak self] _ in
                    Task { @MainActor in _ = self?.checkSleep() }
                }
            }
            emit()
        case "retry":
            failure = nil
            if let run = lastRun { select(index: run.index, positionMs: positionMs) }
            else { status = "preparing"; scheduleFill(); emit() }
        case "stop":
            saveBookmark()
            teardown(clearCard: true)
            emit()
        default: throw LearningAudioError("INVALID_COMMAND", "不支持的播放操作")
        }
        let result = snapshot()
        cachedCommands[requestId] = result
        commandOrder.append(requestId)
        if commandOrder.count > 128 { cachedCommands.removeValue(forKey: commandOrder.removeFirst()) }
        return result
    }

    func snapshot() -> [String: Any] {
        let run = lastRun
        let currentSettings = run?.prepared.settings ?? settings
        var result: [String: Any] = [:]
        result["protocolVersion"] = 2
        result["engineId"] = engineId
        result["sessionId"] = sessionId as Any? ?? NSNull()
        result["ownerId"] = manifest?.ownerId as Any? ?? NSNull()
        result["seq"] = seq
        result["status"] = status
        result["desiredPlaying"] = desiredPlaying
        result["isSeeking"] = seekInProgress
        result["previewAssetId"] = previewAssetId as Any? ?? NSNull()
        result["previewState"] = previewAssetId == nil ? NSNull()
            : (previewPlayer == nil ? "preparing" : (previewPlayer?.timeControlStatus == .playing ? "playing" : "paused")) as Any
        result["itemId"] = run?.prepared.entry.id as Any? ?? NSNull()
        result["runId"] = run?.id as Any? ?? NSNull()
        result["itemIndex"] = run?.index ?? nextIndex
        result["itemCount"] = manifest?.entries.count ?? 0
        result["title"] = run?.prepared.entry.title as Any? ?? NSNull()
        result["meaning"] = run?.prepared.entry.meaning as Any? ?? NSNull()
        result["exampleText"] = run?.prepared.entry.exampleText as Any? ?? NSNull()
        result["positionMs"] = positionMs
        result["durationMs"] = run?.prepared.durationMs ?? 0
        let spans: [[String: Any]] = run?.prepared.spans.map {
            ["kind": $0.kind.rawValue, "startMs": $0.startMs, "endMs": $0.endMs]
        } ?? []
        result["spans"] = spans
        result["activeSettings"] = dictionary(currentSettings)
        result["pendingSettings"] = currentSettings == desiredSettings ? NSNull() : dictionary(desiredSettings)
        result["bufferedItemCount"] = player.items().count
        result["sleepDeadlineEpochMs"] = sleepDeadline.map { $0.timeIntervalSince1970 * 1000 } as Any? ?? NSNull()
        result["reason"] = reason as Any? ?? NSNull()
        result["error"] = failure.map { ["code": $0.code, "message": $0.message] } as Any? ?? NSNull()
        return result
    }

    func waitForCleanup() async { await cleanupTask?.value }

    var usesSystemNowPlayingClock: Bool {
        if #available(iOS 16.0, *), let session = systemNowPlayingSession as? MPNowPlayingSession {
            return session.automaticallyPublishesNowPlayingInfo
        }
        return false
    }

    var systemNowPlayingIsActive: Bool {
        if #available(iOS 16.0, *), let session = systemNowPlayingSession as? MPNowPlayingSession { return session.isActive }
        return false
    }

    var systemNowPlayingSessionIdentity: ObjectIdentifier? {
        systemNowPlayingSession.map(ObjectIdentifier.init)
    }

    // Read-only diagnostics used by the native integration harness. The default
    // info center is a different session on iOS 16+ and cannot verify this one.
    var nowPlayingInfoSnapshot: [String: Any]? {
        if #available(iOS 16.0, *), let session = systemNowPlayingSession as? MPNowPlayingSession {
            return session.nowPlayingInfoCenter.nowPlayingInfo
        }
        return MPNowPlayingInfoCenter.default().nowPlayingInfo
    }

    private var positionMs: Double {
        guard let run = lastRun else { return 0 }
        if player.currentItem === run.item {
            let value = player.currentTime().seconds * 1000
            if value.isFinite { return min(run.prepared.durationMs, max(0, value)) }
        }
        return min(run.prepared.durationMs, max(0, lastPositionMs))
    }

    private func play() throws {
        guard !interrupted else { return }
        if previewAssetId != nil {
            previewWantedPlaying = true
            try activateAudioSession()
            previewPlayer?.play()
            publishNowPlaying(force: true)
            logNowPlayingTransport("playPreview")
            emit()
            return
        }
        let wasFailed = status == "failed"
        desiredPlaying = true
        failure = nil
        if status == "ended" { select(index: desiredSettings.autoNext == false ? (lastRun?.index ?? 0) : 0); return }
        if wasFailed { select(index: lastRun?.index ?? max(0, nextIndex), positionMs: positionMs); return }
        try activateAudioSession()
        if completedRunId != nil {
            status = "waiting"
            advanceCompletedRunIfReady()
            scheduleFill()
        } else if player.currentItem != nil, !seekInProgress, !replacingCurrent { player.play() }
        else { status = "waiting"; scheduleFill() }
        schedulePrefetch()
        publishNowPlaying(force: true)
        logNowPlayingTransport("play")
        emit()
    }

    private func pause(reason: String) {
        if previewAssetId != nil {
            previewWantedPlaying = false
            previewPlayer?.pause()
            if reason != "user" { previewResumeMain = false }
            self.reason = reason
            publishNowPlaying(force: true)
            logNowPlayingTransport("pausePreview")
            emit()
            return
        }
        desiredPlaying = false
        player.pause()
        self.reason = reason
        if manifest != nil, status != "ended", status != "failed" {
            status = player.currentItem == nil && lastRun == nil ? "preparing" : "paused"
        }
        publishNowPlaying(force: true)
        logNowPlayingTransport("pause")
        saveBookmark()
        emit()
    }

    private func select(index: Int, positionMs: Double = 0) {
        guard let manifest, manifest.entries.indices.contains(index) else { return }
        if previewResumeMain { desiredPlaying = true }
        clearPreview()
        revision += 1
        settingsRevision += 1
        seekRevision += 1
        fillTask?.cancel()
        fillTask = nil
        prefetchTask?.cancel()
        prefetchTask = nil
        player.pause()
        publishNowPlaying(force: true)
        for item in player.items() where item !== player.currentItem { player.remove(item) }
        replacingCurrent = player.currentItem != nil
        completedRunId = nil
        runs.removeAll()
        lastRun = nil
        lastPositionMs = 0
        nextIndex = index
        restorePositionMs = positionMs > 0 ? positionMs : nil
        seekInProgress = false
        failure = nil
        status = "preparing"
        reason = "select"
        // Keep existing system card until the target is actually ready.
        scheduleFill()
        emit()
    }

    private func seek(positionMs: Double, run: Run) {
        if player.currentItem !== run.item {
            select(index: run.index, positionMs: positionMs)
            return
        }
        seekRevision += 1
        let ticket = seekRevision
        let session = sessionId
        seekInProgress = true
        player.pause()
        status = "paused"
        reason = "seek"
        publishNowPlaying(force: true)
        let target = min(run.prepared.durationMs, max(0, positionMs))
        player.seek(to: CMTime(seconds: target / 1000, preferredTimescale: 48000),
                    toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] finished in
            Task { @MainActor in
                guard let self, finished, self.seekRevision == ticket,
                      self.sessionId == session, self.lastRun?.id == run.id else { return }
                self.seekInProgress = false
                self.restorePositionMs = nil
                self.lastPositionMs = target
                self.status = "paused"
                if self.desiredPlaying && !self.interrupted && !self.checkSleep() {
                    do { try self.activateAudioSession(); self.player.play() }
                    catch { self.fail(error) }
                }
                self.publishNowPlaying(force: true)
                self.saveBookmark()
                self.emit()
            }
        }
        emit()
    }

    private func discardFuture() {
        settingsRevision += 1
        fillTask?.cancel()
        fillTask = nil
        prefetchTask?.cancel()
        prefetchTask = nil
        for item in player.items() where item !== player.currentItem {
            runs.removeValue(forKey: ObjectIdentifier(item))
            player.remove(item)
        }
        if let run = lastRun { nextIndex = desiredSettings.successor(of: run.index, count: manifest?.entries.count ?? 0) ?? -1 }
        scheduleFill()
    }

    private func scheduleFill() {
        guard fillTask == nil, let manifest, let builder, let provider else { return }
        let session = sessionId
        let ticket = settingsRevision
        let settingsForFuture = desiredSettings
        fillTask = Task { [weak self] in
            guard let self else { return }
            if self.player.currentItem == nil || self.replacingCurrent, manifest.entries.indices.contains(self.nextIndex) {
                let ids = manifest.entries[self.nextIndex].requiredAssetIds(settings: settingsForFuture)
                let keys = Set(ids.compactMap { manifest.assets[$0] }.map { $0.id + ":" + $0.revision })
                await provider.cancelUnneeded(keeping: keys)
            }
            var skipped = 0
            while !Task.isCancelled, self.sessionId == session, self.settingsRevision == ticket,
                  (self.replacingCurrent || self.player.items().count < 3), manifest.entries.indices.contains(self.nextIndex) {
                let index = self.nextIndex
                let entry = manifest.entries[index]
                do {
                    let buildSettings = self.lastRun == nil && self.restorePositionMs != nil ? self.settings : settingsForFuture
                    let prepared = try await builder.build(entry: entry, assets: manifest.assets, settings: buildSettings)
                    guard !Task.isCancelled, self.sessionId == session, self.settingsRevision == ticket else { return }
                    let item = prepared.makePlayerItem()
                    let run = Run(id: UUID().uuidString, index: index, prepared: prepared, item: item)
                    self.setNowPlayingMetadata(item, entry: entry, runId: run.id)
                    guard self.replacingCurrent || self.player.canInsert(item, after: nil) else {
                        throw LearningAudioError("QUEUE_FAILED", "无法加入原生队列")
                    }
                    if self.player.currentItem == nil { try self.activateAudioSession() }
                    self.runs[ObjectIdentifier(item)] = run
                    if self.replacingCurrent {
                        self.player.replaceCurrentItem(with: item)
                        self.replacingCurrent = false
                        self.releaseRetiredResources()
                    } else {
                        self.player.insert(item, after: nil)
                    }
                    self.nextIndex = settingsForFuture.successor(of: index, count: manifest.entries.count) ?? -1
                    self.currentItemChanged()
                    self.advanceCompletedRunIfReady()
                    if self.lastRun?.id == run.id {
                        if let position = self.restorePositionMs {
                            self.seek(positionMs: position >= prepared.durationMs - 1 ? 0 : position, run: run)
                        }
                        else {
                            if self.desiredPlaying && !self.interrupted && !self.checkSleep() { self.player.play() }
                        }
                    }
                    skipped = 0
                } catch {
                    guard !Task.isCancelled, self.sessionId == session, self.settingsRevision == ticket else { return }
                    if (error as? LearningAudioError)?.code == "NO_PLAYABLE_AUDIO", skipped < manifest.entries.count {
                        skipped += 1
                        self.nextIndex = index + 1 < manifest.entries.count ? index + 1
                            : (settingsForFuture.loopMode == .off ? -1 : 0)
                        if self.nextIndex < 0 {
                            if self.lastRun == nil || self.completedRunId == self.lastRun?.id { self.fail(error) }
                            break
                        }
                        if skipped < manifest.entries.count { continue }
                    }
                    if self.lastRun == nil || self.completedRunId == self.lastRun?.id { self.fail(error) }
                    else { self.failure = error as? LearningAudioError ?? LearningAudioError("ASSET_UNAVAILABLE", error.localizedDescription) }
                    break
                }
            }
            guard self.sessionId == session, self.settingsRevision == ticket else { return }
            self.fillTask = nil
            self.schedulePrefetch()
            self.emit()
        }
    }

    private func schedulePrefetch() {
        guard desiredPlaying, prefetchTask == nil, let manifest, let provider, nextIndex >= 0, desiredSettings.loopMode != .item else { return }
        let start = max(0, nextIndex)
        let settings = desiredSettings
        let session = sessionId
        let ticket = settingsRevision
        prefetchTask = Task { [weak self] in
            for entry in manifest.entries.dropFirst(start).prefix(12) {
                if Task.isCancelled || self?.desiredPlaying != true { break }
                for id in entry.requiredAssetIds(settings: settings) {
                    if Task.isCancelled || self?.desiredPlaying != true { break }
                    if let asset = manifest.assets[id] { _ = try? await provider.resolve(asset) }
                }
            }
            if self?.sessionId == session, self?.settingsRevision == ticket { self?.prefetchTask = nil }
        }
    }

    private func currentItemChanged() {
        guard let item = player.currentItem, let run = runs[ObjectIdentifier(item)] else { return }
        if lastRun?.id != run.id {
            lastRun = run
            currentItemObservation = item.observe(\.status, options: [.initial, .new]) { [weak self, weak item] _, _ in
                Task { @MainActor in
                    guard let self, let item, self.lastRun?.item === item else { return }
                    if item.status == .readyToPlay { self.activateSystemNowPlayingSession() }
                    else if item.status == .failed { self.fail(item.error ?? LearningAudioError("PLAYBACK_FAILED", "当前音频无法播放")) }
                }
            }
            lastPositionMs = 0
            settings = run.prepared.settings
            reason = "itemChanged"
            failure = nil
            // Drop completed run objects and decoder references.
            let live = Set(player.items().map(ObjectIdentifier.init))
            runs = runs.filter { live.contains($0.key) }
            if restorePositionMs == nil {
                status = !desiredPlaying ? "paused" : (player.timeControlStatus == .playing ? "playing" : "waiting")
                publishNowPlaying(force: true)
                saveBookmark()
            }
        }
        scheduleFill()
        emit()
    }

    private func itemEnded(_ item: AVPlayerItem) {
        if previewPlayer?.currentItem === item { finishPreview(resumeMain: true); return }
        guard let run = lastRun, run.item === item else { return }
        guard completedRunId != run.id else { return }
        completedRunId = run.id
        lastPositionMs = run.prepared.durationMs
        if advanceCompletedRunIfReady() { return }
        if nextIndex < 0 {
            desiredPlaying = false
            status = "ended"
            reason = "queueEnded"
            saveBookmark()
        } else {
            status = desiredPlaying ? "waiting" : "paused"
            scheduleFill()
        }
        publishNowPlaying(force: true)
        emit()
    }

    @discardableResult
    private func advanceCompletedRunIfReady() -> Bool {
        guard let run = lastRun, completedRunId == run.id,
              player.currentItem === run.item, player.items().count > 1 else { return false }
        completedRunId = nil
        player.advanceToNextItem()
        currentItemChanged()
        if desiredPlaying && !interrupted && !checkSleep() { player.play() }
        return true
    }

    private func transportChanged() {
        guard manifest != nil, !seekInProgress, restorePositionMs == nil,
              status != "ended", status != "failed" else { return }
        switch player.timeControlStatus {
        case .playing: status = "playing"; reason = nil
        case .waitingToPlayAtSpecifiedRate: status = desiredPlaying ? "waiting" : "paused"
        case .paused:
            if status != "ended" && status != "failed" && status != "preparing" {
                status = desiredPlaying ? "waiting" : "paused"
            }
        @unknown default: break
        }
        publishNowPlaying()
        emit()
    }

    private func activateAudioSession() throws {
        let audio = AVAudioSession.sharedInstance()
        if audio.category != .playback || audio.mode != .spokenAudio {
            try audio.setCategory(.playback, mode: .spokenAudio)
        }
        try audio.setActive(true)
        if #available(iOS 16.0, *), systemNowPlayingSession == nil {
            let session = MPNowPlayingSession(players: [player])
            systemNowPlayingSession = session
            nowPlayingTransport = player
        }
        if #available(iOS 16.0, *), let session = systemNowPlayingSession as? MPNowPlayingSession,
           !session.automaticallyPublishesNowPlayingInfo {
            session.automaticallyPublishesNowPlayingInfo = true
        }
        if remoteTargets.isEmpty { registerRemoteCommands() }
        UIApplication.shared.beginReceivingRemoteControlEvents()
    }

    private var remoteCommandCenter: MPRemoteCommandCenter {
        if #available(iOS 16.0, *), let session = systemNowPlayingSession as? MPNowPlayingSession {
            return session.remoteCommandCenter
        }
        return MPRemoteCommandCenter.shared()
    }

    private func setNowPlayingMetadata(_ item: AVPlayerItem, entry: LearningEntry, runId: String) {
        guard let manifest else { return }
        if #available(iOS 16.0, *) {
            // Static content only. AVPlayer owns duration, elapsed, rate and
            // progress; pause/resume must never rewrite these keys manually.
            item.nowPlayingInfo = [
                MPMediaItemPropertyTitle: entry.title,
                MPMediaItemPropertyArtist: manifest.title,
                MPMediaItemPropertyAlbumTitle: "漫语町",
                MPNowPlayingInfoPropertyExternalContentIdentifier: manifest.id + ":" + runId,
            ]
        }
    }

    private func bindNowPlayingTransport(_ transport: AVPlayer) {
        if #available(iOS 16.0, *), let session = systemNowPlayingSession as? MPNowPlayingSession,
           nowPlayingTransport !== transport {
            // Always retain one player in the session. Preview uses its own
            // actual timebase, then returns to the untouched main player.
            session.addPlayer(transport)
            if let previous = nowPlayingTransport { session.removePlayer(previous) }
            nowPlayingTransport = transport
            activateSystemNowPlayingSession()
        }
    }

    private func activateSystemNowPlayingSession() {
        guard !activatingNowPlayingSession else { return }
        if #available(iOS 16.0, *), let session = systemNowPlayingSession as? MPNowPlayingSession,
           !session.isActive, session.canBecomeActive {
            activatingNowPlayingSession = true
            Task { @MainActor [weak self] in
                let active = await session.becomeActiveIfPossible()
                guard let self, self.systemNowPlayingSession === session else { return }
                self.activatingNowPlayingSession = false
                NSLog("%@", "[MANYU_LEARNING_AUDIO] nowPlaying.active mode=playerClock active=\(active)")
            }
        }
    }

    private func publishNowPlaying(force: Bool = false) {
        guard let run = lastRun, let manifest, restorePositionMs == nil else { return }
        if #available(iOS 16.0, *) {
            setRemoteEnabled(true)
            activateSystemNowPlayingSession()
            return
        }
        let transport = previewPlayer ?? player
        let wantsPlaying = previewAssetId == nil ? desiredPlaying : previewWantedPlaying
        let rate = wantsPlaying && !interrupted && (previewAssetId != nil || (status != "ended" && status != "failed"))
            && transport.timeControlStatus == .playing && !seekInProgress ? 1.0 : 0.0
        let key = run.id + ":" + (previewAssetId ?? "main") + ":" + String(rate)
        guard force || key != lastNowPlayingKey else { return }
        lastNowPlayingKey = key
        manualNowPlayingWriteCount += 1
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [
            MPMediaItemPropertyTitle: run.prepared.entry.title,
            MPMediaItemPropertyArtist: manifest.title,
            MPMediaItemPropertyAlbumTitle: "漫语町",
            MPMediaItemPropertyPlaybackDuration: (previewPrepared ?? run.prepared).durationMs / 1000,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: previewPlayer.map { max(0, $0.currentTime().seconds.isFinite ? $0.currentTime().seconds : 0) } ?? positionMs / 1000,
            MPNowPlayingInfoPropertyPlaybackRate: rate,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0
        ]
        setRemoteEnabled(true)
    }

    private func logNowPlayingTransport(_ action: String) {
        let info = nowPlayingInfoSnapshot
        let transport = previewPlayer ?? player
        let time = transport.currentTime().seconds
        let fields: [String: Any] = [
            "action": action, "mode": usesSystemNowPlayingClock ? "playerClock" : "legacyManual",
            "assetType": (previewPrepared ?? lastRun?.prepared)?.playbackURL == nil ? "composition" : "localM4A",
            "runId": lastRun?.id ?? "none", "positionMs": time.isFinite ? time * 1000 : 0,
            "systemElapsedMs": ((info?[MPNowPlayingInfoPropertyElapsedPlaybackTime] as? NSNumber)?.doubleValue ?? 0) * 1000,
            "systemRate": (info?[MPNowPlayingInfoPropertyPlaybackRate] as? NSNumber)?.doubleValue ?? 0,
            "systemDurationMs": ((info?[MPMediaItemPropertyPlaybackDuration] as? NSNumber)?.doubleValue ?? 0) * 1000,
            "systemProgress": (info?[MPNowPlayingInfoPropertyPlaybackProgress] as? NSNumber)?.doubleValue ?? -1,
            "manualClockWrites": manualNowPlayingWriteCount,
        ]
        if let data = try? JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys]),
           let value = String(data: data, encoding: .utf8) {
            NSLog("%@", "[MANYU_LEARNING_AUDIO] nowPlaying.transport " + value)
        }
    }

    private func registerRemoteCommands() {
        let center = remoteCommandCenter
        center.skipForwardCommand.isEnabled = false
        center.skipBackwardCommand.isEnabled = false
        let actions: [(MPRemoteCommand, String)] = [
            (center.playCommand, "play"), (center.pauseCommand, "pause"),
            (center.togglePlayPauseCommand, "toggle"),
            (center.nextTrackCommand, "nextItem"), (center.previousTrackCommand, "previousItem")
        ]
        for (command, type) in actions {
            let target = command.addTarget { [weak self] _ in
                Task { @MainActor in
                    guard let self, let session = self.sessionId else { return }
                    let wantsPlaying = self.previewAssetId == nil ? self.desiredPlaying : self.previewWantedPlaying
                    let action = type == "toggle" ? (wantsPlaying ? "pause" : "play") : type
                    _ = try? self.command(requestId: UUID().uuidString, expectedSessionId: session, action: ["type": action])
                }
                return .success
            }
            remoteTargets.append((command, target))
        }
        let target = center.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let event = event as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            let position = event.positionTime * 1000
            Task { @MainActor in
                guard let self, let run = self.lastRun else { return }
                if let preview = self.previewPlayer {
                    preview.seek(to: CMTime(seconds: position / 1000, preferredTimescale: 48000))
                    self.publishNowPlaying(force: true)
                    return
                }
                self.seek(positionMs: position, run: run)
            }
            return .success
        }
        remoteTargets.append((center.changePlaybackPositionCommand, target))
        setRemoteEnabled(false)
    }

    private func setRemoteEnabled(_ enabled: Bool) {
        let center = remoteCommandCenter
        func update(_ command: MPRemoteCommand, _ value: Bool) {
            // Pause/resume do not change available commands. Avoid sending an
            // identical command list update alongside the automatic clock.
            if command.isEnabled != value { command.isEnabled = value }
        }
        update(center.playCommand, enabled)
        update(center.pauseCommand, enabled)
        update(center.togglePlayPauseCommand, enabled)
        update(center.nextTrackCommand, enabled && (lastRun?.index ?? 0) + 1 < (manifest?.entries.count ?? 0))
        update(center.previousTrackCommand, enabled && (lastRun?.index ?? 0) > 0)
        update(center.changePlaybackPositionCommand, enabled)
    }

    private func handleInterruption(type: UInt?, options: UInt) {
        guard manifest != nil else { return }
        if type == AVAudioSession.InterruptionType.began.rawValue {
            interrupted = true
            player.pause()
            previewPlayer?.pause()
            status = "paused"
            reason = "interruption"
            publishNowPlaying(force: true)
            saveBookmark()
            emit()
        } else if type == AVAudioSession.InterruptionType.ended.rawValue {
            interrupted = false
            let wantsPlaying = previewAssetId == nil ? desiredPlaying : previewWantedPlaying
            if AVAudioSession.InterruptionOptions(rawValue: options).contains(.shouldResume), wantsPlaying, !checkSleep() {
                do { try play() } catch { fail(error) }
            } else { pause(reason: "interruptionEnded") }
        }
    }

    @discardableResult
    private func checkSleep() -> Bool {
        guard let deadline = sleepDeadlineContinuous, deadline <= Self.continuousTime() else { return false }
        saveBookmark()
        teardown(clearCard: true)
        reason = "sleep"
        emit()
        return true
    }

    private func saveBookmark() {
        guard let manifest, let run = lastRun, restorePositionMs == nil else { return }
        let bookmark = Bookmark(manifestId: manifest.id, ownerId: manifest.ownerId,
                                entryId: run.prepared.entry.id, settings: run.prepared.settings,
                                pendingSettings: desiredSettings == run.prepared.settings ? nil : desiredSettings,
                                positionMs: positionMs)
        do {
            let url = root.appendingPathComponent("native-learning-audio/bookmark.json")
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(bookmark).write(to: url, options: .atomic)
            lastCheckpointUptime = ProcessInfo.processInfo.systemUptime
        } catch { print("[MANYU_LEARNING_AUDIO] checkpoint.failed " + error.localizedDescription) }
    }

    private func readBookmark() -> Bookmark? {
        guard let data = try? Data(contentsOf: root.appendingPathComponent("native-learning-audio/bookmark.json")) else { return nil }
        return try? JSONDecoder().decode(Bookmark.self, from: data)
    }

    private func fail(_ error: Error) {
        failure = error as? LearningAudioError ?? LearningAudioError("PLAYBACK_FAILED", error.localizedDescription)
        let system = error as NSError
        NSLog("%@", "[MANYU_LEARNING_AUDIO] playback.failure code=\(failure?.code ?? "PLAYBACK_FAILED") domain=\(system.domain) nativeCode=\(system.code) itemIndex=\(lastRun?.index ?? nextIndex)")
        player.pause()
        status = "failed"
        reason = "error"
        publishNowPlaying(force: true)
        emit()
    }

    private func teardown(clearCard: Bool) {
        if clearCard {
            setRemoteEnabled(false)
            for (command, target) in remoteTargets { command.removeTarget(target) }
            remoteTargets.removeAll()
            if #available(iOS 16.0, *), let session = systemNowPlayingSession as? MPNowPlayingSession {
                session.automaticallyPublishesNowPlayingInfo = false
                session.nowPlayingInfoCenter.nowPlayingInfo = nil
                // One MPNowPlayingSession belongs to this process-lifetime
                // AVPlayer. End a learning session without destroying/rebinding
                // the system observers while AVPlayerItem work is still queued.
                activatingNowPlayingSession = false
            } else {
                MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
            }
        }
        clearPreview()
        currentItemObservation = nil
        revision += 1
        settingsRevision += 1
        seekRevision += 1
        fillTask?.cancel(); fillTask = nil
        prefetchTask?.cancel(); prefetchTask = nil
        sleepTimer?.invalidate(); sleepTimer = nil; sleepDeadline = nil; sleepDeadlineContinuous = nil
        desiredPlaying = false
        player.pause()
        if clearCard {
            player.removeAllItems()
        } else {
            for item in player.items() where item !== player.currentItem { player.remove(item) }
        }
        replacingCurrent = player.currentItem != nil
        completedRunId = nil
        if let provider, let sessionId {
            retiredResources.append((provider, sessionId))
        }
        if !replacingCurrent { releaseRetiredResources() }
        provider = nil
        builder = nil
        manifest = nil
        manifestPath = nil
        sessionId = nil
        loadRequestId = nil
        runs.removeAll()
        lastRun = nil
        lastPositionMs = 0
        seekInProgress = false
        restorePositionMs = nil
        interrupted = false
        nextIndex = 0
        failure = nil
        reason = nil
        status = "idle"
        lastNowPlayingKey = nil
        cachedCommands.removeAll()
        commandOrder.removeAll()
        if clearCard {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    private func releaseRetiredResources() {
        guard !retiredResources.isEmpty else { return }
        let resources = retiredResources
        retiredResources.removeAll()
        let previousCleanup = cleanupTask
        cleanupTask = Task {
            await previousCleanup?.value
            for (provider, id) in resources {
                await provider.removeLease(id: id)
                await provider.cancel()
            }
        }
    }

    private func emit() {
        seq += 1
        onSnapshot?(snapshot())
    }

    private func previewExample(assetId: String) {
        guard let manifest, let builder, let run = lastRun else { return }
        let resumeMain = previewAssetId == nil ? desiredPlaying : previewResumeMain
        let mainStatus = previewAssetId == nil ? status : previewMainStatus
        clearPreview()
        player.pause()
        desiredPlaying = false
        status = "paused"
        previewResumeMain = resumeMain
        previewMainStatus = mainStatus
        previewWantedPlaying = true
        previewAssetId = assetId
        let ticket = previewRevision
        let session = sessionId
        let entry = LearningEntry(id: run.prepared.entry.id, title: run.prepared.entry.title, exampleAssetId: assetId)
        var recipe = run.prepared.settings
        recipe.contentMode = .example
        recipe.repeatCount = 1
        publishNowPlaying(force: true)
        saveBookmark()
        emit()
        previewTask = Task { [weak self] in
            do {
                let prepared = try await builder.build(entry: entry, assets: manifest.assets, settings: recipe, includeTrailingGap: false)
                guard let self, !Task.isCancelled, self.previewRevision == ticket, self.sessionId == session else { return }
                guard self.lastRun?.id == run.id else { self.finishPreview(resumeMain: false); return }
                self.previewTask = nil
                self.previewPrepared = prepared
                let item = prepared.makePlayerItem()
                self.setNowPlayingMetadata(item, entry: entry, runId: "preview:" + assetId)
                let preview = AVPlayer(playerItem: item)
                self.previewPlayer = preview
                self.bindNowPlayingTransport(preview)
                self.previewObservations.append(preview.observe(\.timeControlStatus, options: [.new]) { [weak self, weak preview] _, _ in
                    Task { @MainActor in
                        guard let self, let preview, self.previewPlayer === preview else { return }
                        self.publishNowPlaying()
                        self.emit()
                    }
                })
                self.previewObservations.append(item.observe(\.status, options: [.new]) { [weak self, weak item] _, _ in
                    Task { @MainActor in
                        guard let self, let item, self.previewPlayer?.currentItem === item, item.status == .failed else { return }
                        self.clearPreview()
                        self.fail(LearningAudioError("PLAYBACK_FAILED", "例句播放失败"))
                    }
                })
                try self.activateAudioSession()
                if self.previewWantedPlaying && !self.interrupted && !self.checkSleep() { preview.play() }
                self.publishNowPlaying(force: true)
                self.emit()
            } catch {
                guard let self, !Task.isCancelled, self.previewRevision == ticket, self.sessionId == session else { return }
                self.clearPreview()
                self.fail(error)
            }
        }
    }

    private func clearPreview() {
        previewRevision += 1
        previewTask?.cancel(); previewTask = nil
        previewObservations.removeAll()
        if previewPlayer != nil { bindNowPlayingTransport(player) }
        previewPlayer?.pause()
        previewPlayer?.replaceCurrentItem(with: nil)
        previewPlayer = nil
        previewPrepared = nil
        previewAssetId = nil
        previewResumeMain = false
        previewWantedPlaying = false
        previewMainStatus = "paused"
    }

    private func finishPreview(resumeMain: Bool) {
        guard previewAssetId != nil else { return }
        let shouldResume = resumeMain && previewResumeMain
        let mainStatus = previewMainStatus
        clearPreview()
        status = mainStatus == "ended" ? "ended" : "paused"
        if shouldResume && !interrupted && !checkSleep() {
            do { try play() } catch { fail(error) }
        } else {
            publishNowPlaying(force: true)
            emit()
        }
    }

    private static func continuousTime() -> TimeInterval {
        var info = mach_timebase_info_data_t()
        mach_timebase_info(&info)
        return Double(mach_continuous_time()) * Double(info.numer) / Double(info.denom) / 1_000_000_000
    }

    private func dictionary<T: Encodable>(_ value: T) -> [String: Any] {
        guard let data = try? JSONEncoder().encode(value),
              let result = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
        return result
    }
}
