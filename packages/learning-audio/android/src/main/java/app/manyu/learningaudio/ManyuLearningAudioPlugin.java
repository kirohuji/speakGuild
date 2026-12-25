package app.manyu.learningaudio;

import android.Manifest;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONObject;

@CapacitorPlugin(
    name = "ManyuLearningAudio",
    permissions = {
        @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications")
    }
)
public class ManyuLearningAudioPlugin extends Plugin {
    private static final String TAG = "MANYU_LEARNING_AUDIO";
    private final Handler main = new Handler(Looper.getMainLooper());
    private LearningPlaybackSession session;

    @Override
    public void load() {
        session = LearningPlaybackSession.shared(getContext());
        session.setListener(snapshot -> notifyListeners("snapshot", jsSnapshot(snapshot), false));
        Log.i(TAG, "bridge.ready protocol=2 build=android-local-file-v2");
    }

    @PluginMethod
    public void getCapabilities(PluginCall call) {
        JSObject result = new JSObject();
        result.put("supported", true);
        result.put("protocolVersion", 2);
        result.put("nativeBuild", "android-local-file-v2");
        result.put("nowPlayingMode", "playerClock");
        call.resolve(result);
    }

    @PluginMethod
    public void loadSession(PluginCall call) {
        String path = call.getString("manifestRelativePath");
        String requestId = call.getString("requestId");
        JSObject raw = call.getObject("initialSettings");
        if (path == null || requestId == null || raw == null) {
            call.reject("缺少收听清单、设置或命令 ID", "INVALID_MANIFEST");
            return;
        }
        maybeRequestNotifications();
        main.post(() -> {
            try {
                LearningAudioModels.PlaybackSettings settings = LearningAudioModels.PlaybackSettings.fromJson(raw);
                JSONObject snapshot = session.load(
                    path,
                    settings,
                    call.getString("startItemId"),
                    requestId,
                    call.getString("fallbackStartItemId")
                );
                JSObject result = new JSObject();
                result.put("snapshot", jsSnapshot(snapshot));
                call.resolve(result);
            } catch (Exception error) {
                reject(call, error);
            }
        });
    }

    @PluginMethod
    public void command(PluginCall call) {
        String requestId = call.getString("requestId");
        String sessionId = call.getString("sessionId");
        JSObject action = call.getObject("action");
        if (requestId == null || sessionId == null || action == null) {
            call.reject("缺少会话或操作参数", "INVALID_COMMAND");
            return;
        }
        maybeRequestNotifications();
        main.post(() -> {
            try {
                JSONObject snapshot = session.command(requestId, sessionId, action);
                JSObject result = new JSObject();
                result.put("snapshot", jsSnapshot(snapshot));
                if ("stop".equals(action.optString("type"))) {
                    new Thread(() -> {
                        session.waitForCleanup();
                        call.resolve(result);
                    }).start();
                    return;
                }
                call.resolve(result);
            } catch (Exception error) {
                reject(call, error);
            }
        });
    }

    @PluginMethod
    public void getSnapshot(PluginCall call) {
        main.post(() -> {
            try {
                JSObject result = new JSObject();
                result.put("snapshot", jsSnapshot(session.snapshot()));
                call.resolve(result);
            } catch (Exception error) {
                reject(call, error);
            }
        });
    }

    @PluginMethod
    public void isPathInUse(PluginCall call) {
        String path = call.getString("relativePath");
        if (path == null) {
            call.reject("缺少相对路径", "INVALID_PATH");
            return;
        }
        new Thread(() -> {
            session.waitForCleanup();
            JSObject result = new JSObject();
            result.put("inUse", session.isPathInUse(path));
            call.resolve(result);
        }).start();
    }

    @PermissionCallback
    private void notificationsCallback(PluginCall call) {
        // Playback continues even if the user declines lock-screen notifications.
    }

    private void maybeRequestNotifications() {
        if (Build.VERSION.SDK_INT >= 33
            && getPermissionState("notifications") != com.getcapacitor.PermissionState.GRANTED
            && getActivity() != null) {
            getActivity().requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, 0);
        }
    }

    private static JSObject jsSnapshot(JSONObject snapshot) {
        try {
            return JSObject.fromJSONObject(snapshot);
        } catch (Exception error) {
            return new JSObject();
        }
    }

    private void reject(PluginCall call, Exception error) {
        String code = error instanceof LearningAudioError ? ((LearningAudioError) error).code : "NATIVE_AUDIO_ERROR";
        String message = error.getMessage() == null ? "音频播放失败，请重试" : error.getMessage();
        Log.e(TAG, "bridge.failure method=" + call.getMethodName() + " code=" + code, error);
        call.reject(message, code, error);
    }
}
