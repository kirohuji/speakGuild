import Foundation
import Capacitor
import LearningAudioCore

@objc(ManyuLearningAudioPlugin)
public class LearningAudioPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ManyuLearningAudioPlugin"
    public let jsName = "ManyuLearningAudio"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getCapabilities", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "loadSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "command", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getSnapshot", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isPathInUse", returnType: CAPPluginReturnPromise)
    ]

    override public func load() {
        Task { @MainActor [weak self] in
            LearningPlaybackSession.shared.onSnapshot = { [weak self] snapshot in
                self?.notifyListeners("snapshot", data: snapshot, retainUntilConsumed: false)
            }
        }
    }

    @objc public func getCapabilities(_ call: CAPPluginCall) {
        let mode: String
        if #available(iOS 16.0, *) { mode = "playerClock" } else { mode = "legacyManual" }
        let build = "local-file-v2-20261201"
        NSLog("%@", "[MANYU_LEARNING_AUDIO] bridge.ready protocol=2 build=\(build) nowPlaying=\(mode)")
        call.resolve(["supported": true, "protocolVersion": 2, "nativeBuild": build, "nowPlayingMode": mode])
    }

    @objc public func loadSession(_ call: CAPPluginCall) {
        guard let path = call.getString("manifestRelativePath"),
              let requestId = call.getString("requestId"),
              let raw = call.getObject("initialSettings") else {
            call.reject("缺少收听清单、设置或命令 ID", "INVALID_MANIFEST")
            return
        }
        Task { @MainActor in
            do {
                let data = try JSONSerialization.data(withJSONObject: raw)
                let settings = try JSONDecoder().decode(PlaybackSettings.self, from: data)
                let result = try await LearningPlaybackSession.shared.load(
                    path: path, initialSettings: settings,
                    startItemId: call.getString("startItemId"), requestId: requestId,
                    fallbackStartItemId: call.getString("fallbackStartItemId")
                )
                call.resolve(["snapshot": result])
            } catch { self.reject(call, error) }
        }
    }

    @objc public func command(_ call: CAPPluginCall) {
        guard let requestId = call.getString("requestId"), let sessionId = call.getString("sessionId"),
              let action = call.getObject("action") else {
            call.reject("缺少会话或操作参数", "INVALID_COMMAND")
            return
        }
        Task { @MainActor in
            do {
                let session = LearningPlaybackSession.shared
                let result = try session.command(
                    requestId: requestId, expectedSessionId: sessionId, action: action
                )
                if action["type"] as? String == "stop" { await session.waitForCleanup() }
                call.resolve(["snapshot": result])
            } catch { self.reject(call, error) }
        }
    }

    @objc public func getSnapshot(_ call: CAPPluginCall) {
        Task { @MainActor in call.resolve(["snapshot": LearningPlaybackSession.shared.snapshot()]) }
    }

    @objc public func isPathInUse(_ call: CAPPluginCall) {
        guard let path = call.getString("relativePath") else {
            call.reject("缺少相对路径", "INVALID_PATH")
            return
        }
        let root = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        Task { @MainActor in
            await LearningPlaybackSession.shared.waitForCleanup()
            let inUse = await Task.detached {
                AudioAssetProvider.isLeased(root: root, relativePath: path)
            }.value
            call.resolve(["inUse": inUse])
        }
    }

    private func reject(_ call: CAPPluginCall, _ error: Error) {
        let native = error as? LearningAudioError
        let system = error as NSError
        NSLog("%@", "[MANYU_LEARNING_AUDIO] bridge.failure method=\(call.methodName ?? "unknown") code=\(native?.code ?? "NATIVE_AUDIO_ERROR") domain=\(system.domain) nativeCode=\(system.code)")
        call.reject(error.localizedDescription, native?.code ?? "NATIVE_AUDIO_ERROR", error)
    }
}
