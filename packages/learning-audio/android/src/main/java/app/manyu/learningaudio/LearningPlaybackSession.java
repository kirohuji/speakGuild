package app.manyu.learningaudio;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;

import androidx.annotation.Nullable;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.session.MediaSession;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicReference;

final class LearningPlaybackSession {
    interface SnapshotListener {
        void onSnapshot(JSONObject snapshot);
    }

    private static final String TAG = "MANYU_LEARNING_AUDIO";
    private static LearningPlaybackSession shared;

    static synchronized LearningPlaybackSession shared(Context context) {
        if (shared == null) shared = new LearningPlaybackSession(context.getApplicationContext());
        return shared;
    }

    static synchronized LearningPlaybackSession peek() {
        return shared;
    }

    final String engineId = UUID.randomUUID().toString();
    private final Context context;
    private final File root;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final ExoPlayer player;
    private final ExoPlayer previewPlayer;
    private MediaSession mediaSession;
    private SnapshotListener listener;

    private LearningAudioModels.LearningManifest manifest;
    private String sessionId;
    private LearningAudioModels.PlaybackSettings settings = new LearningAudioModels.PlaybackSettings();
    private LearningAudioModels.PlaybackSettings desiredSettings = new LearningAudioModels.PlaybackSettings();
    private boolean desiredPlaying;
    private String status = "idle";
    private String reason;
    private LearningAudioError failure;
    private int seq;
    private int revision;
    private int settingsRevision;
    private AudioAssetProvider provider;
    private PreparedItemBuilder builder;
    private Future<?> fillTask;
    private Future<?> prefetchTask;
    private Future<?> cleanupTask;
    private final List<Retired> retired = new ArrayList<>();
    private Run lastRun;
    private final List<Run> queuedRuns = new ArrayList<>();
    private int nextIndex;
    private double lastPositionMs;
    private int seekRevision;
    private boolean seeking;
    private int pendingSeekTicket;
    private String pendingSeekSession;
    private Run pendingSeekRun;
    private double pendingSeekTarget;
    private boolean interrupted;
    private boolean replacingCurrent;
    private String completedRunId;
    private Long sleepDeadlineEpochMs;
    private long sleepDeadlineElapsed;
    private Runnable sleepRunnable;
    private long lastCheckpointElapsed;
    private final Map<String, JSONObject> cachedCommands = new LinkedHashMap<>();
    private final List<String> commandOrder = new ArrayList<>();
    private String loadRequestId;
    private Double restorePositionMs;
    private String previewAssetId;
    private PreparedLearningItem previewPrepared;
    private boolean previewWantedPlaying;
    private boolean previewResumeMain;
    private String previewMainStatus = "paused";
    private int previewRevision;
    private Future<?> previewTask;
    private AudioFocusRequest audioFocusRequest;
    private final AudioManager.OnAudioFocusChangeListener focusListener = change -> {
        if (change == AudioManager.AUDIOFOCUS_LOSS) onAudioFocusLost(true);
        else if (change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) onAudioFocusLost(false);
        else if (change == AudioManager.AUDIOFOCUS_GAIN) onAudioFocusGained();
    };
    private boolean tickerRunning;
    private boolean pruning;
    private byte[] nowPlayingArtworkBytes;
    private boolean artworkLoaded;
    private String lastPublishedNowPlayingTitle;
    private String lastPublishedNowPlayingArtist;
    private boolean publishingNowPlaying;

    private static final class Run {
        final String id;
        final int index;
        final PreparedLearningItem prepared;
        int startMediaIndex;
        final int partCount;

        Run(String id, int index, PreparedLearningItem prepared, int startMediaIndex, int partCount) {
            this.id = id;
            this.index = index;
            this.prepared = prepared;
            this.startMediaIndex = startMediaIndex;
            this.partCount = partCount;
        }
    }

    private static final class Retired {
        final AudioAssetProvider provider;
        final String sessionId;

        Retired(AudioAssetProvider provider, String sessionId) {
            this.provider = provider;
            this.sessionId = sessionId;
        }
    }

    private LearningPlaybackSession(Context context) {
        this.context = context;
        this.root = context.getFilesDir();
        deleteRecursively(new File(root, "native-learning-audio/leases"));
        deleteRecursively(new File(root, "native-learning-audio/rendered"));
        player = new ExoPlayer.Builder(context).build();
        previewPlayer = new ExoPlayer.Builder(context).build();
        player.setWakeMode(C.WAKE_MODE_LOCAL);
        previewPlayer.setWakeMode(C.WAKE_MODE_LOCAL);
        player.setAudioAttributes(
            new androidx.media3.common.AudioAttributes.Builder()
                .setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_SPEECH)
                .build(),
            false
        );
        player.addListener(new Player.Listener() {
            @Override public void onMediaItemTransition(@Nullable MediaItem mediaItem, int reason) {
                currentItemChanged();
            }
            @Override public void onPlaybackStateChanged(int playbackState) {
                if (playbackState == Player.STATE_ENDED) itemEnded();
                transportChanged();
            }
            @Override public void onIsPlayingChanged(boolean isPlaying) {
                transportChanged();
            }
            @Override public void onPlayerError(PlaybackException error) {
                fail(new LearningAudioError("PLAYBACK_FAILED", "当前组合播放失败"));
            }
            @Override public void onPositionDiscontinuity(
                Player.PositionInfo oldPosition,
                Player.PositionInfo newPosition,
                int reason
            ) {
                if (reason == Player.DISCONTINUITY_REASON_SEEK) finishSeek();
            }
        });
        previewPlayer.addListener(new Player.Listener() {
            @Override public void onPlaybackStateChanged(int playbackState) {
                if (playbackState == Player.STATE_ENDED) finishPreview(true);
            }
            @Override public void onPlayerError(PlaybackException error) {
                clearPreview();
                fail(new LearningAudioError("PLAYBACK_FAILED", "例句播放失败"));
            }
        });
        startTicker();
    }

    void setListener(SnapshotListener listener) {
        this.listener = listener;
    }

    MediaSession mediaSession() {
        if (mediaSession == null) {
            MediaSession.Builder builder = new MediaSession.Builder(context, new LearningAudioForwardingPlayer(player, this));
            Intent launch = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
            if (launch != null) {
                launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
                int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
                builder.setSessionActivity(PendingIntent.getActivity(context, 0, launch, flags));
            }
            mediaSession = builder.build();
        }
        return mediaSession;
    }

    JSONObject load(
        String path,
        LearningAudioModels.PlaybackSettings initialSettings,
        String startItemId,
        String requestId,
        String fallbackStartItemId
    ) throws Exception {
        if (requestId.equals(loadRequestId) && manifest != null) return snapshot();
        initialSettings.validate();
        revision += 1;
        int ticket = revision;
        File url = AudioAssetProvider.containedFile(root, path);
        byte[] data = FileIo.read(url);
        if (data.length > 32 * 1024 * 1024) throw new LearningAudioError("INVALID_MANIFEST", "收听清单过大");
        LearningAudioModels.LearningManifest decoded = LearningAudioModels.LearningManifest.fromJson(
            new JSONObject(new String(data, StandardCharsets.UTF_8))
        );
        if (ticket != revision) throw new LearningAudioError("STALE_COMMAND", "已有更新的会话操作");
        if (manifest != null && manifest.id.equals(decoded.id) && manifest.ownerId.equals(decoded.ownerId)) {
            loadRequestId = requestId;
            return snapshot();
        }
        teardown(false);
        int setupTicket = revision;
        manifest = decoded;
        sessionId = UUID.randomUUID().toString();
        loadRequestId = requestId;
        settings = initialSettings.copy();
        desiredSettings = initialSettings.copy();
        nextIndex = indexOf(startItemId != null ? startItemId : fallbackStartItemId);
        Bookmark bookmark = readBookmark();
        if (startItemId == null && bookmark != null && decoded.id.equals(bookmark.manifestId)
            && decoded.ownerId.equals(bookmark.ownerId)) {
            int index = indexOf(bookmark.entryId);
            if (index >= 0) {
                settings = bookmark.settings.copy();
                desiredSettings = bookmark.pendingSettings != null ? bookmark.pendingSettings.copy() : bookmark.settings.copy();
                nextIndex = index;
                restorePositionMs = Math.max(0, bookmark.positionMs);
            }
        }
        if (nextIndex < 0) nextIndex = 0;
        provider = new AudioAssetProvider(root);
        builder = new PreparedItemBuilder(provider, root);
        provider.writeLease(sessionId, new ArrayList<>(decoded.assets.values()));
        if (setupTicket != revision) throw new LearningAudioError("STALE_COMMAND", "已有更新的会话操作");
        status = "preparing";
        failure = null;
        desiredPlaying = false;
        emit();
        scheduleFill();
        return snapshot();
    }

    JSONObject command(String requestId, String expectedSessionId, JSONObject action) throws Exception {
        JSONObject cached = cachedCommands.get(requestId);
        if (cached != null) return cached;
        if (sessionId == null || !sessionId.equals(expectedSessionId) || manifest == null) {
            throw new LearningAudioError("STALE_SESSION", "收听会话已变化");
        }
        String type = action == null ? null : action.optString("type", null);
        if (type == null || type.isEmpty()) throw new LearningAudioError("INVALID_COMMAND", "缺少操作类型");
        if (checkSleep()) return snapshot();
        switch (type) {
            case "play" -> play();
            case "pause" -> pause("user");
            case "previewExample" -> {
                String assetId = action.optString("assetId", "");
                if (assetId.isEmpty() || !manifest.assets.containsKey(assetId)) {
                    throw new LearningAudioError("INVALID_COMMAND", "例句音频不在当前清单中");
                }
                previewExample(assetId);
            }
            case "cancelPreview" -> finishPreview(false);
            case "nextItem" -> {
                if (manifest.isContinuous()) seekContinuousCue(1);
                else {
                    int index = replacingCurrent ? nextIndex : (lastRun != null ? lastRun.index : nextIndex);
                    if (index + 1 < manifest.entries.size()) select(index + 1, 0);
                }
            }
            case "previousItem" -> {
                if (manifest.isContinuous()) seekContinuousCue(-1);
                else select(Math.max(0, (replacingCurrent ? nextIndex : (lastRun != null ? lastRun.index : nextIndex)) - 1), 0);
            }
            case "replayItem" -> {
                desiredPlaying = true;
                if (manifest.isContinuous() && lastRun != null) seek(0, lastRun);
                else select(lastRun != null ? lastRun.index : nextIndex, 0);
            }
            case "selectItem" -> {
                String itemId = action.optString("itemId", "");
                int index = indexOf(itemId);
                if (index < 0) throw new LearningAudioError("INVALID_COMMAND", "词条不在当前队列中");
                select(index, 0);
            }
            case "seek" -> {
                if (lastRun == null || !lastRun.id.equals(action.optString("runId", ""))) {
                    throw new LearningAudioError("STALE_COMMAND", "定位目标已经变化");
                }
                double position = action.optDouble("positionMs", Double.NaN);
                if (!Double.isFinite(position)) {
                    throw new LearningAudioError("STALE_COMMAND", "定位目标已经变化");
                }
                seek(position, lastRun);
            }
            case "updateSettings" -> {
                JSONObject patch = action.optJSONObject("settings");
                if (patch == null) throw new LearningAudioError("INVALID_SETTINGS", "缺少播放设置");
                desiredSettings = LearningAudioModels.PlaybackSettings.merge(desiredSettings, patch);
                if (manifest.isContinuous()) {
                    settings = desiredSettings.copy();
                    applyPlaybackRate();
                } else {
                    discardFuture();
                }
                saveBookmark();
                emit();
            }
            case "setSleepTimer" -> {
                int minutes = action.optInt("minutes", -1);
                if (minutes != 0 && minutes != 15 && minutes != 30 && minutes != 60) {
                    throw new LearningAudioError("INVALID_COMMAND", "不支持的睡眠时长");
                }
                if (sleepRunnable != null) main.removeCallbacks(sleepRunnable);
                sleepDeadlineEpochMs = minutes == 0 ? null : System.currentTimeMillis() + minutes * 60_000L;
                sleepDeadlineElapsed = minutes == 0 ? 0 : SystemClock.elapsedRealtime() + minutes * 60_000L;
                if (minutes > 0) {
                    sleepRunnable = () -> checkSleep();
                    main.postDelayed(sleepRunnable, minutes * 60_000L);
                }
                emit();
            }
            case "retry" -> {
                failure = null;
                if (lastRun != null) select(lastRun.index, positionMs());
                else {
                    status = "preparing";
                    scheduleFill();
                    emit();
                }
            }
            case "stop" -> {
                saveBookmark();
                teardown(true);
                emit();
            }
            default -> throw new LearningAudioError("INVALID_COMMAND", "不支持的播放操作");
        }
        JSONObject result = snapshot();
        cachedCommands.put(requestId, result);
        commandOrder.add(requestId);
        if (commandOrder.size() > 128) cachedCommands.remove(commandOrder.remove(0));
        return result;
    }

    JSONObject snapshot() {
        Run run = lastRun;
        LearningAudioModels.PlaybackSettings currentSettings = run != null ? run.prepared.settings : settings;
        JSONObject result = new JSONObject();
        try {
            result.put("protocolVersion", 2);
            result.put("engineId", engineId);
            result.put("sessionId", sessionId == null ? JSONObject.NULL : sessionId);
            result.put("ownerId", manifest == null ? JSONObject.NULL : manifest.ownerId);
            result.put("seq", seq);
            result.put("status", status);
            result.put("desiredPlaying", desiredPlaying);
            result.put("isSeeking", seeking);
            result.put("previewAssetId", previewAssetId == null ? JSONObject.NULL : previewAssetId);
            result.put("previewState", previewAssetId == null ? JSONObject.NULL
                : (previewPlayer.getPlaybackState() == Player.STATE_IDLE ? "preparing"
                : (previewPlayer.isPlaying() ? "playing" : "paused")));
            result.put("itemId", run == null ? JSONObject.NULL : run.prepared.entry.id);
            result.put("runId", run == null ? JSONObject.NULL : run.id);
            result.put("itemIndex", run != null ? run.index : nextIndex);
            result.put("itemCount", manifest == null ? 0 : manifest.entries.size());
            double position = positionMs();
            Integer cueIndex = continuousCueIndex(position);
            LearningAudioModels.PlaybackCue cue = continuousCue(position);
            result.put("title", cue != null && cue.text != null && !cue.text.trim().isEmpty()
                ? cue.text
                : (run == null ? JSONObject.NULL : run.prepared.entry.title));
            result.put("meaning", cue != null && cue.translation != null
                ? cue.translation
                : (run == null || run.prepared.entry.meaning == null ? JSONObject.NULL : run.prepared.entry.meaning));
            result.put("exampleText", run == null || run.prepared.entry.exampleText == null ? JSONObject.NULL : run.prepared.entry.exampleText);
            result.put("positionMs", position);
            result.put("durationMs", run == null ? 0 : run.prepared.durationMs);
            result.put("cueIndex", cueIndex == null ? JSONObject.NULL : cueIndex);
            JSONArray spans = new JSONArray();
            if (run != null) {
                for (LearningAudioModels.TimelineSpan span : run.prepared.spans) spans.put(span.toJson());
            }
            result.put("spans", spans);
            result.put("activeSettings", currentSettings.toJson());
            result.put("pendingSettings", currentSettings.equalsSettings(desiredSettings) ? JSONObject.NULL : desiredSettings.toJson());
            result.put("bufferedItemCount", queuedRuns.size());
            result.put("sleepDeadlineEpochMs", sleepDeadlineEpochMs == null ? JSONObject.NULL : sleepDeadlineEpochMs);
            result.put("reason", reason == null ? JSONObject.NULL : reason);
            if (failure == null) result.put("error", JSONObject.NULL);
            else {
                JSONObject error = new JSONObject();
                error.put("code", failure.code);
                error.put("message", failure.getMessage());
                result.put("error", error);
            }
        } catch (Exception error) {
            Log.e(TAG, "snapshot.failed", error);
        }
        return result;
    }

    void waitForCleanup() {
        Future<?> task = cleanupTask;
        if (task != null) {
            try { task.get(); } catch (Exception ignored) {}
        }
    }

    boolean isPathInUse(String relativePath) {
        waitForCleanup();
        return AudioAssetProvider.isLeased(root, relativePath);
    }

    File root() {
        return root;
    }

    void handleRemote(String type) {
        if (sessionId == null) return;
        try {
            command(UUID.randomUUID().toString(), sessionId, new JSONObject().put("type", type));
        } catch (Exception error) {
            Log.w(TAG, "remote.failed " + type, error);
        }
    }

    void handleRemoteSeek(double positionMs) {
        if (previewAssetId != null) {
            previewPlayer.seekTo(Math.round(positionMs));
            emit();
            return;
        }
        if (lastRun != null) seek(positionMs, lastRun);
    }

    long nowPlayingDurationMs() {
        if (previewPrepared != null) return Math.max(0, Math.round(previewPrepared.durationMs));
        if (lastRun != null) return Math.max(0, Math.round(lastRun.prepared.durationMs));
        return 0;
    }

    long nowPlayingPositionMs() {
        return Math.max(0, Math.round(positionMs()));
    }

    String nowPlayingTitle() {
        if (previewAssetId != null && lastRun != null) return lastRun.prepared.entry.title;
        LearningAudioModels.PlaybackCue cue = continuousCue(positionMs());
        if (cue != null && cue.text != null && !cue.text.trim().isEmpty()) return cue.text;
        if (lastRun != null) return lastRun.prepared.entry.title;
        return manifest == null ? "漫语町" : manifest.title;
    }

    String nowPlayingArtist() {
        LearningAudioModels.LearningEntry entry = lastRun == null ? null : lastRun.prepared.entry;
        if (manifest != null && manifest.isContinuous()) {
            LearningAudioModels.PlaybackCue cue = continuousCue(positionMs());
            if (cue != null && cue.translation != null && !cue.translation.trim().isEmpty()) {
                return cue.translation.trim();
            }
            return manifest.title;
        }
        String example = entry != null && entry.exampleText != null ? entry.exampleText.trim() : "";
        String phase = currentNowPlayingPhase();
        if ((previewAssetId != null || "example".equals(phase)) && !example.isEmpty()) return example;
        String meaning = entry != null && entry.meaning != null ? entry.meaning.trim() : "";
        if (!meaning.isEmpty()) return meaning;
        if (manifest != null && manifest.title != null && !manifest.title.trim().isEmpty()) return manifest.title;
        return "漫语町";
    }

    MediaMetadata nowPlayingMediaMetadata() {
        String title = nowPlayingTitle();
        String artist = nowPlayingArtist();
        MediaMetadata.Builder builder = new MediaMetadata.Builder()
            .setTitle(title == null || title.isEmpty() ? "漫语町" : title)
            .setArtist(artist == null || artist.isEmpty() ? "漫语町" : artist)
            .setAlbumTitle("漫语町");
        long durationMs = nowPlayingDurationMs();
        // Media3 1.8 rejects C.TIME_UNSET here; omit duration until it is known.
        if (durationMs > 0) builder.setDurationMs(durationMs);
        byte[] artwork = nowPlayingArtwork();
        if (artwork != null && artwork.length > 0) {
            builder.setArtworkData(artwork, MediaMetadata.PICTURE_TYPE_FRONT_COVER);
        }
        return builder.build();
    }

    byte[] nowPlayingArtwork() {
        if (artworkLoaded) return nowPlayingArtworkBytes;
        artworkLoaded = true;
        Bitmap bitmap = loadBrandLogoBitmap();
        if (bitmap == null) return null;
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        bitmap.compress(Bitmap.CompressFormat.JPEG, 90, output);
        nowPlayingArtworkBytes = output.toByteArray();
        return nowPlayingArtworkBytes;
    }

    private String currentNowPlayingPhase() {
        if (previewAssetId != null) return "example";
        if (lastRun == null) return null;
        return lastRun.prepared.phase(positionMs());
    }

    private Bitmap loadBrandLogoBitmap() {
        Bitmap decoded = BitmapFactory.decodeResource(context.getResources(), R.drawable.manyu_now_playing_logo);
        if (decoded != null) return scaleArtwork(decoded);
        String[] assetPaths = { "public/logo.png", "logo.png" };
        for (String path : assetPaths) {
            try (InputStream input = context.getAssets().open(path)) {
                Bitmap asset = BitmapFactory.decodeStream(input);
                if (asset != null) return scaleArtwork(asset);
            } catch (Exception ignored) {
            }
        }
        try {
            Drawable icon = context.getPackageManager().getApplicationIcon(context.getPackageName());
            if (icon instanceof BitmapDrawable && ((BitmapDrawable) icon).getBitmap() != null) {
                return scaleArtwork(((BitmapDrawable) icon).getBitmap());
            }
            int width = Math.max(1, icon.getIntrinsicWidth());
            int height = Math.max(1, icon.getIntrinsicHeight());
            Bitmap bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(bitmap);
            icon.setBounds(0, 0, canvas.getWidth(), canvas.getHeight());
            icon.draw(canvas);
            return scaleArtwork(bitmap);
        } catch (Exception ignored) {
            return null;
        }
    }

    private static Bitmap scaleArtwork(Bitmap source) {
        int width = source.getWidth();
        int height = source.getHeight();
        int longest = Math.max(width, height);
        if (longest <= 512) return source;
        float scale = 512f / longest;
        return Bitmap.createScaledBitmap(source, Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), true);
    }

    void onAudioFocusLost(boolean permanent) {
        interrupted = true;
        player.pause();
        previewPlayer.pause();
        status = "paused";
        reason = "interruption";
        saveBookmark();
        emit();
        if (permanent) desiredPlaying = false;
    }

    void onAudioFocusGained() {
        if (!interrupted) return;
        interrupted = false;
        boolean wantsPlaying = previewAssetId == null ? desiredPlaying : previewWantedPlaying;
        if (wantsPlaying && !checkSleep()) {
            try { play(); } catch (Exception error) { fail(asError(error)); }
        }
    }

    void onBecomingNoisy() {
        pause("headphonesDisconnected");
    }

    private void play() throws Exception {
        if (interrupted) interrupted = false;
        if (previewAssetId != null) {
            previewWantedPlaying = true;
            requestFocus();
            previewPlayer.play();
            emit();
            return;
        }
        boolean wasFailed = "failed".equals(status);
        desiredPlaying = true;
        failure = null;
        if ("ended".equals(status)) {
            select(Boolean.FALSE.equals(desiredSettings.autoNext) ? (lastRun != null ? lastRun.index : 0) : 0, 0);
            return;
        }
        if (wasFailed) {
            select(lastRun != null ? lastRun.index : Math.max(0, nextIndex), positionMs());
            return;
        }
        requestFocus();
        startService();
        if (completedRunId != null) {
            status = "waiting";
            if (!advanceCompletedRunIfReady()) {
                restartEndedPlayerIfNeeded();
                if (player.getMediaItemCount() > 0 && !seeking && !replacingCurrent) {
                    player.play();
                    applyPlaybackRate();
                    transportChanged();
                }
            }
            scheduleFill();
        } else if (player.getMediaItemCount() > 0 && !seeking && !replacingCurrent) {
            restartEndedPlayerIfNeeded();
            player.play();
            applyPlaybackRate();
            transportChanged();
        } else {
            status = "waiting";
            scheduleFill();
        }
        schedulePrefetch();
        emit();
    }

    private void restartEndedPlayerIfNeeded() {
        if (player.getPlaybackState() == Player.STATE_IDLE) player.prepare();
        if (player.getPlaybackState() != Player.STATE_ENDED) return;
        if (lastRun != null) player.seekTo(Math.max(0, lastRun.startMediaIndex), 0);
        else player.seekToDefaultPosition();
    }

    private void pause(String pauseReason) {
        if (previewAssetId != null) {
            previewWantedPlaying = false;
            previewPlayer.pause();
            if (!"user".equals(pauseReason)) previewResumeMain = false;
            reason = pauseReason;
            emit();
            return;
        }
        desiredPlaying = false;
        player.pause();
        reason = pauseReason;
        if (manifest != null && !"ended".equals(status) && !"failed".equals(status)) {
            status = player.getMediaItemCount() == 0 && lastRun == null ? "preparing" : "paused";
        }
        saveBookmark();
        emit();
    }

    private void select(int index, double positionMs) {
        if (manifest == null || index < 0 || index >= manifest.entries.size()) return;
        if (previewResumeMain) desiredPlaying = true;
        clearPreview();
        revision += 1;
        settingsRevision += 1;
        seekRevision += 1;
        cancelFill();
        cancelPrefetch();
        player.pause();
        replacingCurrent = player.getMediaItemCount() > 0;
        if (!replacingCurrent) player.clearMediaItems();
        queuedRuns.clear();
        completedRunId = null;
        lastRun = null;
        lastPositionMs = 0;
        nextIndex = index;
        restorePositionMs = positionMs > 0 ? positionMs : null;
        seeking = false;
        failure = null;
        status = "preparing";
        reason = "select";
        scheduleFill();
        emit();
    }

    private void seek(double positionMs, Run run) {
        if (lastRun == null || lastRun != run) {
            select(run.index, positionMs);
            return;
        }
        seekRevision += 1;
        int ticket = seekRevision;
        String session = sessionId;
        seeking = true;
        player.pause();
        status = "paused";
        reason = "seek";
        double target = Math.min(run.prepared.durationMs, Math.max(0, positionMs));
        seekPlayerToTimeline(run, target);
        pendingSeekTicket = ticket;
        pendingSeekSession = session;
        pendingSeekRun = run;
        pendingSeekTarget = target;
        // Local files usually finish seek immediately; keep a short fallback if no discontinuity arrives.
        main.postDelayed(this::finishSeek, 300);
        emit();
    }

    private void finishSeek() {
        if (!seeking) return;
        if (seekRevision != pendingSeekTicket) return;
        if (sessionId == null || !sessionId.equals(pendingSeekSession) || lastRun != pendingSeekRun) {
            seeking = false;
            restorePositionMs = null;
            return;
        }
        seeking = false;
        restorePositionMs = null;
        lastPositionMs = pendingSeekTarget;
        status = "paused";
        if (desiredPlaying && !interrupted && !checkSleep()) {
            try {
                requestFocus();
                player.play();
                applyPlaybackRate();
                transportChanged();
            } catch (Exception error) {
                fail(asError(error));
            }
        }
        saveBookmark();
        emit();
    }

    private void discardFuture() {
        settingsRevision += 1;
        cancelFill();
        cancelPrefetch();
        if (lastRun != null) {
            pruneCompletedRuns();
            while (queuedRuns.size() > 1) {
                Run removed = queuedRuns.remove(queuedRuns.size() - 1);
                removeRunMedia(removed);
            }
            Integer successor = desiredSettings.successor(lastRun.index, manifest == null ? 0 : manifest.entries.size());
            nextIndex = successor == null ? -1 : successor;
        }
        scheduleFill();
    }

    private void scheduleFill() {
        if (fillTask != null || manifest == null || builder == null || provider == null) return;
        if (!replacingCurrent && liveBufferedCount() >= 3) return;
        if (nextIndex < 0 || nextIndex >= manifest.entries.size()) return;
        String session = sessionId;
        int ticket = settingsRevision;
        LearningAudioModels.PlaybackSettings settingsForFuture = desiredSettings.copy();
        fillTask = worker.submit(() -> {
            int skipped = 0;
            try {
                while (true) {
                    FillWork work = callOnMain(() -> nextFillWork(session, ticket, settingsForFuture));
                    if (work == null) break;
                    try {
                        PreparedLearningItem prepared;
                        if (work.continuous && work.mediaId != null) {
                            prepared = builder.buildContinuous(work.entry, work.assets, work.buildSettings, work.mediaId);
                        } else {
                            prepared = builder.build(work.entry, work.assets, work.buildSettings, true);
                        }
                        runOnMain(() -> enqueuePrepared(work.index, prepared, settingsForFuture, session, ticket));
                        skipped = 0;
                    } catch (LearningAudioError error) {
                        int skippedCount = skipped + 1;
                        Boolean shouldContinue = callOnMain(() -> handleFillError(error, work.index, settingsForFuture, session, ticket, skippedCount));
                        skipped = skippedCount;
                        if (Boolean.TRUE.equals(shouldContinue)) continue;
                        break;
                    }
                }
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            } catch (Exception error) {
                main.post(() -> fail(asError(error)));
            } finally {
                main.post(() -> {
                    if (sessionId != null && sessionId.equals(session) && settingsRevision == ticket) {
                        fillTask = null;
                        scheduleFill();
                        schedulePrefetch();
                        emit();
                    }
                });
            }
        });
    }

    private FillWork nextFillWork(
        String session,
        int ticket,
        LearningAudioModels.PlaybackSettings settingsForFuture
    ) {
        if (sessionId == null || !sessionId.equals(session) || settingsRevision != ticket || manifest == null) return null;
        if (!replacingCurrent && liveBufferedCount() >= 3) return null;
        if (nextIndex < 0 || nextIndex >= manifest.entries.size()) return null;
        FillWork work = new FillWork();
        work.index = nextIndex;
        work.entry = manifest.entries.get(nextIndex);
        work.assets = manifest.assets;
        work.buildSettings = lastRun == null && restorePositionMs != null ? settings.copy() : settingsForFuture.copy();
        work.continuous = manifest.isContinuous();
        work.mediaId = manifest.continuousMediaAssetId();
        return work;
    }

    private boolean handleFillError(
        LearningAudioError error,
        int index,
        LearningAudioModels.PlaybackSettings settingsForFuture,
        String session,
        int ticket,
        int skipped
    ) {
        if (sessionId == null || !sessionId.equals(session) || settingsRevision != ticket || manifest == null) return false;
        if ("NO_PLAYABLE_AUDIO".equals(error.code) && skipped < manifest.entries.size()) {
            nextIndex = index + 1 < manifest.entries.size()
                ? index + 1
                : ("off".equals(settingsForFuture.loopMode) ? -1 : 0);
            if (nextIndex < 0) {
                if (lastRun == null || (completedRunId != null && completedRunId.equals(lastRun.id))) fail(error);
                return false;
            }
            return skipped < manifest.entries.size();
        }
        if (lastRun == null || (completedRunId != null && lastRun != null && completedRunId.equals(lastRun.id))) fail(error);
        else failure = error;
        return false;
    }

    private int liveBufferedCount() {
        if (lastRun == null) return queuedRuns.size();
        int index = queuedRuns.indexOf(lastRun);
        return index < 0 ? queuedRuns.size() : queuedRuns.size() - index;
    }

    private void enqueuePrepared(
        int index,
        PreparedLearningItem prepared,
        LearningAudioModels.PlaybackSettings settingsForFuture,
        String session,
        int ticket
    ) {
        if (sessionId == null || !sessionId.equals(session) || settingsRevision != ticket) return;
        if (replacingCurrent) {
            player.clearMediaItems();
            queuedRuns.clear();
            replacingCurrent = false;
        }
        int start = player.getMediaItemCount();
        List<MediaItem> items = new ArrayList<>();
        for (PreparedLearningItem.Part part : prepared.parts) {
            items.add(mediaItem(part.file, prepared.entry, prepared));
        }
        player.addMediaItems(items);
        Run run = new Run(UUID.randomUUID().toString(), index, prepared, start, prepared.parts.size());
        queuedRuns.add(run);
        Integer successor = settingsForFuture.successor(index, manifest.entries.size());
        nextIndex = successor == null ? -1 : successor;
        int playbackState = player.getPlaybackState();
        if (playbackState == Player.STATE_IDLE || playbackState == Player.STATE_ENDED) player.prepare();
        currentItemChanged();
        advanceCompletedRunIfReady();
        if (lastRun != null && lastRun.id.equals(run.id)) {
            if (restorePositionMs != null) {
                seek(restorePositionMs >= prepared.durationMs - 1 ? 0 : restorePositionMs, run);
            } else if (desiredPlaying && !interrupted && !checkSleep()) {
                player.play();
                applyPlaybackRate();
            }
        }
    }

    private MediaItem mediaItem(File file, LearningAudioModels.LearningEntry entry, PreparedLearningItem prepared) {
        String meaning = entry.meaning == null ? "" : entry.meaning.trim();
        MediaMetadata.Builder metadata = new MediaMetadata.Builder()
            .setTitle(entry.title)
            .setArtist(meaning.isEmpty() ? "漫语町" : meaning)
            .setAlbumTitle("漫语町");
        byte[] artwork = nowPlayingArtwork();
        if (artwork != null) metadata.setArtworkData(artwork, MediaMetadata.PICTURE_TYPE_FRONT_COVER);
        return new MediaItem.Builder()
            .setUri(android.net.Uri.fromFile(file))
            .setMediaMetadata(metadata.build())
            .build();
    }

    private void publishNowPlaying() {
        if (publishingNowPlaying || pruning || player.getMediaItemCount() <= 0) return;
        int index = player.getCurrentMediaItemIndex();
        if (index < 0 || index >= player.getMediaItemCount()) return;
        String title = nowPlayingTitle();
        String artist = nowPlayingArtist();
        title = title == null || title.isEmpty() ? "漫语町" : title;
        artist = artist == null || artist.isEmpty() ? "漫语町" : artist;
        MediaItem current = player.getMediaItemAt(index);
        if (title.equals(lastPublishedNowPlayingTitle)
            && artist.equals(lastPublishedNowPlayingArtist)
            && current.mediaMetadata != null
            && title.equals(String.valueOf(current.mediaMetadata.title))
            && artist.equals(String.valueOf(current.mediaMetadata.artist))) {
            return;
        }
        publishingNowPlaying = true;
        try {
            player.replaceMediaItem(
                index,
                current.buildUpon().setMediaMetadata(nowPlayingMediaMetadata()).build()
            );
            lastPublishedNowPlayingTitle = title;
            lastPublishedNowPlayingArtist = artist;
        } finally {
            publishingNowPlaying = false;
        }
    }

    private void schedulePrefetch() {
        if (!desiredPlaying || prefetchTask != null || manifest == null || provider == null || nextIndex < 0
            || "item".equals(desiredSettings.loopMode)) return;
        int start = Math.max(0, nextIndex);
        LearningAudioModels.PlaybackSettings prefetchSettings = desiredSettings.copy();
        String session = sessionId;
        int ticket = settingsRevision;
        prefetchTask = worker.submit(() -> {
            int end = Math.min(manifest.entries.size(), start + 12);
            for (int i = start; i < end; i++) {
                if (!desiredPlaying) break;
                for (String id : manifest.entries.get(i).requiredAssetIds(prefetchSettings)) {
                    LearningAudioModels.AudioAssetDescriptor asset = manifest.assets.get(id);
                    if (asset != null) {
                        try { provider.resolve(asset); } catch (Exception ignored) {}
                    }
                }
            }
            main.post(() -> {
                if (sessionId != null && sessionId.equals(session) && settingsRevision == ticket) prefetchTask = null;
            });
        });
    }

    private void currentItemChanged() {
        if (pruning) return;
        Run run = runForMediaIndex(player.getCurrentMediaItemIndex());
        if (run == null) return;
        if (lastRun == null || !lastRun.id.equals(run.id)) {
            lastRun = run;
            lastPositionMs = 0;
            settings = run.prepared.settings.copy();
            reason = "itemChanged";
            failure = null;
            if (restorePositionMs == null) {
                status = (!desiredPlaying || interrupted) ? "paused" : (player.isPlaying() ? "playing" : "waiting");
                saveBookmark();
            }
        }
        applyPlaybackRate();
        pruneCompletedRuns();
        scheduleFill();
        emit();
        publishNowPlaying();
    }

    private void pruneCompletedRuns() {
        if (pruning || lastRun == null) return;
        int dropRuns = 0;
        int dropParts = 0;
        while (dropRuns < queuedRuns.size() && queuedRuns.get(dropRuns) != lastRun) {
            dropParts += queuedRuns.get(dropRuns).partCount;
            dropRuns += 1;
        }
        if (dropRuns <= 0) return;
        pruning = true;
        try {
            int toRemove = Math.min(dropParts, player.getMediaItemCount());
            for (int i = 0; i < toRemove; i++) player.removeMediaItem(0);
            for (int i = 0; i < dropRuns && !queuedRuns.isEmpty(); i++) queuedRuns.remove(0);
            for (Run run : queuedRuns) run.startMediaIndex = Math.max(0, run.startMediaIndex - toRemove);
        } finally {
            pruning = false;
        }
    }

    private void itemEnded() {
        if (previewAssetId != null && previewPlayer.getPlaybackState() == Player.STATE_ENDED) {
            finishPreview(true);
            return;
        }
        if (lastRun == null) return;
        if (completedRunId != null && completedRunId.equals(lastRun.id)) return;
        completedRunId = lastRun.id;
        lastPositionMs = lastRun.prepared.durationMs;
        if (advanceCompletedRunIfReady()) return;
        if (manifest != null && manifest.isContinuous() && "all".equals(desiredSettings.loopMode) && desiredPlaying && !interrupted) {
            completedRunId = null;
            seek(0, lastRun);
            return;
        }
        if (nextIndex < 0) {
            desiredPlaying = false;
            status = "ended";
            reason = "queueEnded";
            saveBookmark();
        } else {
            status = desiredPlaying ? "waiting" : "paused";
            scheduleFill();
        }
        emit();
    }

    private boolean advanceCompletedRunIfReady() {
        if (lastRun == null || completedRunId == null || !completedRunId.equals(lastRun.id)) return false;
        int nextRunIndex = queuedRuns.indexOf(lastRun) + 1;
        if (nextRunIndex <= 0 || nextRunIndex >= queuedRuns.size()) return false;
        completedRunId = null;
        Run next = queuedRuns.get(nextRunIndex);
        player.seekTo(next.startMediaIndex, 0);
        currentItemChanged();
        if (desiredPlaying && !interrupted && !checkSleep()) player.play();
        return true;
    }

    private void transportChanged() {
        if (manifest == null || "failed".equals(status)) return;
        if (player.isPlaying()) {
            seeking = false;
            restorePositionMs = null;
            status = "playing";
            reason = null;
            emit();
            return;
        }
        if (seeking || restorePositionMs != null || "ended".equals(status)) return;
        if (desiredPlaying && !interrupted) {
            status = "waiting";
        } else if (!"preparing".equals(status)) {
            status = "paused";
            if (interrupted && reason == null) reason = "interruption";
        }
        emit();
    }

    private void previewExample(String assetId) {
        if (manifest == null || builder == null || lastRun == null) return;
        boolean resumeMain = previewAssetId == null ? desiredPlaying : previewResumeMain;
        String mainStatus = previewAssetId == null ? status : previewMainStatus;
        clearPreview();
        desiredPlaying = false;
        player.pause();
        status = "paused";
        previewResumeMain = resumeMain;
        previewMainStatus = mainStatus;
        previewWantedPlaying = true;
        previewAssetId = assetId;
        int ticket = ++previewRevision;
        String session = sessionId;
        LearningAudioModels.LearningEntry entry = lastRun.prepared.entry.withExampleAssetId(assetId);
        LearningAudioModels.PlaybackSettings recipe = lastRun.prepared.settings.copy();
        recipe.contentMode = "example";
        recipe.repeatCount = 1;
        saveBookmark();
        emit();
        previewTask = worker.submit(() -> {
            try {
                PreparedLearningItem prepared = builder.build(entry, manifest.assets, recipe, false);
                main.post(() -> {
                    if (previewRevision != ticket || sessionId == null || !sessionId.equals(session)) return;
                    if (lastRun == null) {
                        finishPreview(false);
                        return;
                    }
                    previewPrepared = prepared;
                    previewPlayer.clearMediaItems();
                    for (PreparedLearningItem.Part part : prepared.parts) {
                        previewPlayer.addMediaItem(mediaItem(part.file, entry, prepared));
                    }
                    previewPlayer.prepare();
                    try { requestFocus(); } catch (Exception error) { fail(asError(error)); return; }
                    if (previewWantedPlaying && !interrupted && !checkSleep()) previewPlayer.play();
                    emit();
                });
            } catch (Exception error) {
                main.post(() -> {
                    if (previewRevision != ticket || sessionId == null || !sessionId.equals(session)) return;
                    clearPreview();
                    fail(asError(error));
                });
            }
        });
    }

    private void clearPreview() {
        previewRevision += 1;
        if (previewTask != null) previewTask.cancel(true);
        previewTask = null;
        previewPlayer.pause();
        previewPlayer.clearMediaItems();
        previewPrepared = null;
        previewAssetId = null;
        previewResumeMain = false;
        previewWantedPlaying = false;
        previewMainStatus = "paused";
    }

    private void finishPreview(boolean resumeMain) {
        if (previewAssetId == null) return;
        boolean shouldResume = resumeMain && previewResumeMain;
        String mainStatus = previewMainStatus;
        clearPreview();
        status = "ended".equals(mainStatus) ? "ended" : "paused";
        if (shouldResume && !interrupted && !checkSleep()) {
            try { play(); } catch (Exception error) { fail(asError(error)); }
        } else {
            emit();
        }
    }

    private void seekContinuousCue(int delta) {
        if (manifest == null || !manifest.isContinuous() || lastRun == null || manifest.cues.isEmpty()) return;
        int current = continuousCueIndex(positionMs()) == null ? 0 : continuousCueIndex(positionMs());
        int target = Math.min(Math.max(0, current + delta), manifest.cues.size() - 1);
        seek(manifest.cues.get(target).startMs, lastRun);
    }

    private Integer continuousCueIndex(double positionMs) {
        return manifest == null ? null : manifest.cueIndex(positionMs);
    }

    private LearningAudioModels.PlaybackCue continuousCue(double positionMs) {
        Integer index = continuousCueIndex(positionMs);
        if (manifest == null || index == null || index < 0 || index >= manifest.cues.size()) return null;
        return manifest.cues.get(index);
    }

    private void applyPlaybackRate() {
        Run run = lastRun;
        if (run == null) return;
        int mediaIndex = player.getCurrentMediaItemIndex();
        int partIndex = mediaIndex - run.startMediaIndex;
        float speed = 1f;
        if (partIndex >= 0 && partIndex < run.prepared.parts.size()) {
            speed = (float) run.prepared.parts.get(partIndex).speed;
        } else if (run.prepared.continuous) {
            speed = (float) desiredSettings.speechRate;
        }
        PlaybackParameters current = player.getPlaybackParameters();
        if (Math.abs(current.speed - speed) > 0.01f) player.setPlaybackParameters(new PlaybackParameters(speed));
        if (previewPrepared != null && previewPlayer.getMediaItemCount() > 0) {
            int previewIndex = previewPlayer.getCurrentMediaItemIndex();
            float previewSpeed = previewIndex >= 0 && previewIndex < previewPrepared.parts.size()
                ? (float) previewPrepared.parts.get(previewIndex).speed
                : 1f;
            previewPlayer.setPlaybackParameters(new PlaybackParameters(previewSpeed));
        }
    }

    private double positionMs() {
        if (previewAssetId != null && previewPrepared != null) {
            return timelinePosition(previewPrepared, 0, previewPlayer);
        }
        Run run = lastRun;
        if (run == null) return 0;
        if (player.getMediaItemCount() > 0) {
            double value = timelinePosition(run.prepared, run.startMediaIndex, player);
            if (Double.isFinite(value)) return Math.min(run.prepared.durationMs, Math.max(0, value));
        }
        return Math.min(run.prepared.durationMs, Math.max(0, lastPositionMs));
    }

    private double timelinePosition(PreparedLearningItem prepared, int startMediaIndex, ExoPlayer exoPlayer) {
        int partIndex = exoPlayer.getCurrentMediaItemIndex() - startMediaIndex;
        if (partIndex < 0 || partIndex >= prepared.parts.size()) return lastPositionMs;
        PreparedLearningItem.Part part = prepared.parts.get(partIndex);
        double mediaPos = Math.max(0, exoPlayer.getCurrentPosition());
        double offset = "gap".equals(part.kind) || prepared.continuous ? mediaPos : mediaPos / Math.max(0.01, part.speed);
        if (prepared.continuous) return mediaPos;
        return part.timelineStartMs + offset;
    }

    private void seekPlayerToTimeline(Run run, double target) {
        PreparedLearningItem.Part part = run.prepared.partAt(target);
        if (part == null) return;
        int partIndex = run.prepared.parts.indexOf(part);
        double offset = Math.max(0, target - part.timelineStartMs);
        long mediaPos = Math.round(run.prepared.continuous || "gap".equals(part.kind) ? offset : offset * part.speed);
        player.seekTo(run.startMediaIndex + Math.max(0, partIndex), mediaPos);
        applyPlaybackRate();
    }

    private Run runForMediaIndex(int mediaIndex) {
        for (Run run : queuedRuns) {
            if (mediaIndex >= run.startMediaIndex && mediaIndex < run.startMediaIndex + run.partCount) return run;
        }
        return lastRun;
    }

    private void removeRunMedia(Run run) {
        for (int i = run.partCount - 1; i >= 0; i--) {
            int index = run.startMediaIndex + i;
            if (index < player.getMediaItemCount()) player.removeMediaItem(index);
        }
    }

    private boolean checkSleep() {
        if (sleepDeadlineElapsed <= 0 || SystemClock.elapsedRealtime() < sleepDeadlineElapsed) return false;
        saveBookmark();
        teardown(true);
        reason = "sleep";
        emit();
        return true;
    }

    private void saveBookmark() {
        if (manifest == null || lastRun == null || restorePositionMs != null) return;
        try {
            JSONObject bookmark = new JSONObject();
            bookmark.put("manifestId", manifest.id);
            bookmark.put("ownerId", manifest.ownerId);
            bookmark.put("entryId", lastRun.prepared.entry.id);
            bookmark.put("settings", lastRun.prepared.settings.toJson());
            if (!desiredSettings.equalsSettings(lastRun.prepared.settings)) bookmark.put("pendingSettings", desiredSettings.toJson());
            bookmark.put("positionMs", positionMs());
            File file = new File(root, "native-learning-audio/bookmark.json");
            File parent = file.getParentFile();
            if (parent != null && !parent.exists()) parent.mkdirs();
            FileIo.writeUtf8(file, bookmark.toString());
            lastCheckpointElapsed = SystemClock.elapsedRealtime();
        } catch (Exception error) {
            Log.w(TAG, "checkpoint.failed", error);
        }
    }

    private Bookmark readBookmark() {
        try {
            File file = new File(root, "native-learning-audio/bookmark.json");
            if (!file.isFile()) return null;
            JSONObject json = new JSONObject(FileIo.readUtf8(file));
            Bookmark bookmark = new Bookmark();
            bookmark.manifestId = json.optString("manifestId");
            bookmark.ownerId = json.optString("ownerId");
            bookmark.entryId = json.optString("entryId");
            bookmark.settings = LearningAudioModels.PlaybackSettings.fromJson(json.optJSONObject("settings"));
            if (json.has("pendingSettings") && !json.isNull("pendingSettings")) {
                bookmark.pendingSettings = LearningAudioModels.PlaybackSettings.fromJson(json.optJSONObject("pendingSettings"));
            }
            bookmark.positionMs = json.optDouble("positionMs", 0);
            return bookmark;
        } catch (Exception ignored) {
            return null;
        }
    }

    private void fail(LearningAudioError error) {
        failure = error;
        Log.e(TAG, "playback.failure code=" + error.code + " message=" + error.getMessage());
        player.pause();
        status = "failed";
        reason = "error";
        emit();
    }

    private void teardown(boolean clearCard) {
        clearPreview();
        revision += 1;
        settingsRevision += 1;
        seekRevision += 1;
        cancelFill();
        cancelPrefetch();
        if (sleepRunnable != null) main.removeCallbacks(sleepRunnable);
        sleepRunnable = null;
        sleepDeadlineEpochMs = null;
        sleepDeadlineElapsed = 0;
        desiredPlaying = false;
        player.pause();
        player.clearMediaItems();
        queuedRuns.clear();
        replacingCurrent = false;
        completedRunId = null;
        if (provider != null && sessionId != null) retired.add(new Retired(provider, sessionId));
        releaseRetiredResources();
        provider = null;
        builder = null;
        manifest = null;
        sessionId = null;
        loadRequestId = null;
        lastRun = null;
        lastPublishedNowPlayingTitle = null;
        lastPublishedNowPlayingArtist = null;
        lastPositionMs = 0;
        seeking = false;
        restorePositionMs = null;
        interrupted = false;
        nextIndex = 0;
        failure = null;
        reason = null;
        status = "idle";
        cachedCommands.clear();
        commandOrder.clear();
        if (clearCard) {
            abandonFocus();
            stopService();
        }
    }

    private void releaseRetiredResources() {
        if (retired.isEmpty()) return;
        List<Retired> resources = new ArrayList<>(retired);
        retired.clear();
        Future<?> previous = cleanupTask;
        cleanupTask = worker.submit(() -> {
            if (previous != null) {
                try { previous.get(); } catch (Exception ignored) {}
            }
            for (Retired resource : resources) {
                resource.provider.removeLease(resource.sessionId);
                resource.provider.cancel();
            }
        });
    }

    private void emit() {
        seq += 1;
        lastPositionMs = positionMs();
        if (SystemClock.elapsedRealtime() - lastCheckpointElapsed >= 5000) saveBookmark();
        if (listener != null) listener.onSnapshot(snapshot());
        applyPlaybackRate();
        publishNowPlaying();
    }

    private void startTicker() {
        if (tickerRunning) return;
        tickerRunning = true;
        main.post(new Runnable() {
            @Override public void run() {
                if (manifest != null && (desiredPlaying || previewWantedPlaying || player.isPlaying())) emit();
                main.postDelayed(this, 250);
            }
        });
    }

    private void startService() {
        Intent intent = new Intent(context, LearningAudioPlaybackService.class);
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent);
        else context.startService(intent);
    }

    private void stopService() {
        try {
            context.stopService(new Intent(context, LearningAudioPlaybackService.class));
        } catch (Exception ignored) {
        }
    }

    private void requestFocus() {
        AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) return;
        if (Build.VERSION.SDK_INT >= 26) {
            if (audioFocusRequest == null) {
                audioFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build())
                    .setOnAudioFocusChangeListener(focusListener)
                    .build();
            }
            audio.requestAudioFocus(audioFocusRequest);
        } else {
            audio.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN);
        }
    }

    private void abandonFocus() {
        AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) return;
        if (Build.VERSION.SDK_INT >= 26 && audioFocusRequest != null) audio.abandonAudioFocusRequest(audioFocusRequest);
        else audio.abandonAudioFocus(focusListener);
    }

    private void runOnMain(Runnable action) throws InterruptedException {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            action.run();
            return;
        }
        CountDownLatch latch = new CountDownLatch(1);
        AtomicReference<RuntimeException> error = new AtomicReference<>();
        main.post(() -> {
            try {
                action.run();
            } catch (RuntimeException runtime) {
                error.set(runtime);
            } finally {
                latch.countDown();
            }
        });
        latch.await();
        if (error.get() != null) throw error.get();
    }

    private <T> T callOnMain(Callable<T> action) throws Exception {
        if (Looper.myLooper() == Looper.getMainLooper()) return action.call();
        CountDownLatch latch = new CountDownLatch(1);
        AtomicReference<T> result = new AtomicReference<>();
        AtomicReference<Exception> error = new AtomicReference<>();
        main.post(() -> {
            try {
                result.set(action.call());
            } catch (Exception exception) {
                error.set(exception);
            } finally {
                latch.countDown();
            }
        });
        latch.await();
        if (error.get() != null) throw error.get();
        return result.get();
    }

    private static final class FillWork {
        int index;
        LearningAudioModels.LearningEntry entry;
        java.util.Map<String, LearningAudioModels.AudioAssetDescriptor> assets;
        LearningAudioModels.PlaybackSettings buildSettings;
        boolean continuous;
        String mediaId;
    }

    private int indexOf(String itemId) {
        if (manifest == null || itemId == null) return -1;
        for (int i = 0; i < manifest.entries.size(); i++) {
            if (itemId.equals(manifest.entries.get(i).id)) return i;
        }
        return -1;
    }

    private void cancelFill() {
        if (fillTask != null) fillTask.cancel(true);
        fillTask = null;
    }

    private void cancelPrefetch() {
        if (prefetchTask != null) prefetchTask.cancel(true);
        prefetchTask = null;
    }

    private static LearningAudioError asError(Exception error) {
        return error instanceof LearningAudioError ? (LearningAudioError) error
            : new LearningAudioError("PLAYBACK_FAILED", error.getMessage() == null ? "音频播放失败，请重试" : error.getMessage());
    }

    private static void deleteRecursively(File file) {
        if (file == null || !file.exists()) return;
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) deleteRecursively(child);
        }
        file.delete();
    }

    private static final class Bookmark {
        String manifestId;
        String ownerId;
        String entryId;
        LearningAudioModels.PlaybackSettings settings;
        LearningAudioModels.PlaybackSettings pendingSettings;
        double positionMs;
    }
}
