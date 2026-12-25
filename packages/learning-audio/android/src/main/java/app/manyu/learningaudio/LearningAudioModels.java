package app.manyu.learningaudio;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;

final class LearningAudioModels {
    private LearningAudioModels() {}

    static final class PlaybackSettings {
        String contentMode = "wordExample";
        String loopMode = "off";
        double speechRate = 1;
        int itemGapMs = 2000;
        String accent = "us";
        Integer repeatCount;
        Boolean autoNext;
        Integer wordExampleGapMs;

        PlaybackSettings copy() {
            PlaybackSettings next = new PlaybackSettings();
            next.contentMode = contentMode;
            next.loopMode = loopMode;
            next.speechRate = speechRate;
            next.itemGapMs = itemGapMs;
            next.accent = accent;
            next.repeatCount = repeatCount;
            next.autoNext = autoNext;
            next.wordExampleGapMs = wordExampleGapMs;
            return next;
        }

        void validate() throws LearningAudioError {
            if (!contains(speechRate, 0.75d, 1d, 1.25d, 1.5d)
                || !contains(itemGapMs, 1000, 2000, 3000, 5000)
                || !contains(repeatCount == null ? 1 : repeatCount, 1, 2, 3)
                || !contains(wordExampleGapMs == null ? 1000 : wordExampleGapMs, 1000, 2000, 3000, 5000)) {
                throw new LearningAudioError("INVALID_SETTINGS", "不支持的语速或停顿时长");
            }
            if (!contains(contentMode, "word", "wordExample", "example")
                || !contains(loopMode, "off", "item", "all")
                || !contains(accent, "us", "uk")) {
                throw new LearningAudioError("INVALID_SETTINGS", "不支持的语速或停顿时长");
            }
        }

        Integer successor(int index, int count) {
            if (count <= 0 || index < 0 || index >= count) return null;
            return switch (loopMode) {
                case "item" -> index;
                case "all" -> Boolean.FALSE.equals(autoNext) ? null : (index + 1) % count;
                default -> Boolean.FALSE.equals(autoNext) ? null : (index + 1 < count ? index + 1 : null);
            };
        }

        private static boolean contains(double value, double... allowed) {
            for (double item : allowed) if (item == value) return true;
            return false;
        }

        private static boolean contains(int value, int... allowed) {
            for (int item : allowed) if (item == value) return true;
            return false;
        }

        private static boolean contains(String value, String... allowed) {
            if (value == null) return false;
            for (String item : allowed) if (item.equals(value)) return true;
            return false;
        }

        boolean equalsSettings(PlaybackSettings other) {
            if (other == null) return false;
            return contentMode.equals(other.contentMode)
                && loopMode.equals(other.loopMode)
                && speechRate == other.speechRate
                && itemGapMs == other.itemGapMs
                && accent.equals(other.accent)
                && java.util.Objects.equals(repeatCount, other.repeatCount)
                && java.util.Objects.equals(autoNext, other.autoNext)
                && java.util.Objects.equals(wordExampleGapMs, other.wordExampleGapMs);
        }

        JSONObject toJson() throws JSONException {
            JSONObject json = new JSONObject();
            json.put("contentMode", contentMode);
            json.put("loopMode", loopMode);
            json.put("speechRate", speechRate);
            json.put("itemGapMs", itemGapMs);
            json.put("accent", accent);
            if (repeatCount != null) json.put("repeatCount", repeatCount);
            if (autoNext != null) json.put("autoNext", autoNext);
            if (wordExampleGapMs != null) json.put("wordExampleGapMs", wordExampleGapMs);
            return json;
        }

        static PlaybackSettings fromJson(JSONObject json) throws LearningAudioError {
            if (json == null) throw new LearningAudioError("INVALID_SETTINGS", "缺少播放设置");
            PlaybackSettings settings = new PlaybackSettings();
            settings.contentMode = json.optString("contentMode", "wordExample");
            settings.loopMode = json.optString("loopMode", "off");
            settings.speechRate = json.optDouble("speechRate", 1);
            settings.itemGapMs = json.optInt("itemGapMs", 2000);
            settings.accent = json.optString("accent", "us");
            if (json.has("repeatCount") && !json.isNull("repeatCount")) settings.repeatCount = json.optInt("repeatCount");
            if (json.has("autoNext") && !json.isNull("autoNext")) settings.autoNext = json.optBoolean("autoNext");
            if (json.has("wordExampleGapMs") && !json.isNull("wordExampleGapMs")) {
                settings.wordExampleGapMs = json.optInt("wordExampleGapMs");
            }
            settings.validate();
            return settings;
        }

        static PlaybackSettings merge(PlaybackSettings base, JSONObject patch) throws LearningAudioError {
            try {
                JSONObject values = base.toJson();
                if (patch != null) {
                    Iterator<String> keys = patch.keys();
                    while (keys.hasNext()) {
                        String key = keys.next();
                        values.put(key, patch.get(key));
                    }
                }
                return fromJson(values);
            } catch (JSONException error) {
                throw new LearningAudioError("INVALID_SETTINGS", "缺少播放设置");
            }
        }
    }

    static final class AudioAssetDescriptor {
        final String id;
        final String revision;
        final String sha256;
        final String fileExtension;
        final String localRelativePath;
        final String archiveRelativePath;
        final String archiveEntryPath;

        AudioAssetDescriptor(
            String id,
            String revision,
            String sha256,
            String fileExtension,
            String localRelativePath,
            String archiveRelativePath,
            String archiveEntryPath
        ) {
            this.id = id;
            this.revision = revision == null || revision.isEmpty() ? "1" : revision;
            this.sha256 = sha256;
            this.fileExtension = fileExtension;
            this.localRelativePath = localRelativePath;
            this.archiveRelativePath = archiveRelativePath;
            this.archiveEntryPath = archiveEntryPath;
        }

        String key() {
            return id + ":" + revision;
        }

        static AudioAssetDescriptor fromJson(JSONObject json) throws LearningAudioError {
            if (json == null) throw new LearningAudioError("INVALID_MANIFEST", "清单缺少音频来源");
            String id = json.optString("id", "");
            if (id.isEmpty()) throw new LearningAudioError("INVALID_MANIFEST", "清单缺少音频来源");
            JSONObject archive = json.optJSONObject("archive");
            return new AudioAssetDescriptor(
                id,
                json.optString("revision", "1"),
                emptyToNull(json.optString("sha256", null)),
                emptyToNull(json.optString("fileExtension", null)),
                emptyToNull(json.optString("localRelativePath", null)),
                archive == null ? null : emptyToNull(archive.optString("archiveRelativePath", null)),
                archive == null ? null : emptyToNull(archive.optString("entryPath", null))
            );
        }
    }

    static final class LearningEntry {
        final String id;
        final Integer sourceIndex;
        final String title;
        final String meaning;
        final String exampleText;
        final String wordUsAssetId;
        final String wordUkAssetId;
        final String exampleAssetId;

        LearningEntry(
            String id,
            Integer sourceIndex,
            String title,
            String meaning,
            String exampleText,
            String wordUsAssetId,
            String wordUkAssetId,
            String exampleAssetId
        ) {
            this.id = id;
            this.sourceIndex = sourceIndex;
            this.title = title;
            this.meaning = meaning;
            this.exampleText = exampleText;
            this.wordUsAssetId = wordUsAssetId;
            this.wordUkAssetId = wordUkAssetId;
            this.exampleAssetId = exampleAssetId;
        }

        LearningEntry withExampleAssetId(String assetId) {
            return new LearningEntry(id, sourceIndex, title, meaning, exampleText, wordUsAssetId, wordUkAssetId, assetId);
        }

        String wordAssetId(String accent) {
            if ("uk".equals(accent)) return wordUkAssetId != null ? wordUkAssetId : wordUsAssetId;
            return wordUsAssetId != null ? wordUsAssetId : wordUkAssetId;
        }

        List<String> requiredAssetIds(PlaybackSettings settings) {
            List<String> ids = new ArrayList<>();
            if (!"example".equals(settings.contentMode)) {
                String word = wordAssetId(settings.accent);
                if (word != null) ids.add(word);
            }
            if (!"word".equals(settings.contentMode) && exampleAssetId != null) ids.add(exampleAssetId);
            return ids;
        }

        static LearningEntry fromJson(JSONObject json) throws LearningAudioError {
            String id = json.optString("id", "");
            String title = json.optString("title", "");
            Integer sourceIndex = json.has("sourceIndex") && !json.isNull("sourceIndex") ? json.optInt("sourceIndex") : null;
            return new LearningEntry(
                id,
                sourceIndex,
                title,
                emptyToNull(json.optString("meaning", null)),
                emptyToNull(json.optString("exampleText", null)),
                emptyToNull(json.optString("wordUsAssetId", null)),
                emptyToNull(json.optString("wordUkAssetId", null)),
                emptyToNull(json.optString("exampleAssetId", null))
            );
        }
    }

    static final class PlaybackCue {
        final double startMs;
        final double endMs;
        final String text;
        final String translation;

        PlaybackCue(double startMs, double endMs, String text, String translation) {
            this.startMs = startMs;
            this.endMs = endMs;
            this.text = text;
            this.translation = translation;
        }

        boolean contains(double positionMs) {
            return positionMs >= startMs && positionMs < endMs;
        }

        static PlaybackCue fromJson(JSONObject json) {
            return new PlaybackCue(
                json.optDouble("startMs", 0),
                json.optDouble("endMs", 0),
                json.optString("text", ""),
                emptyToNull(json.optString("translation", null))
            );
        }
    }

    static final class TimelineSpan {
        final String kind;
        final double startMs;
        final double endMs;

        TimelineSpan(String kind, double startMs, double endMs) {
            this.kind = kind;
            this.startMs = startMs;
            this.endMs = endMs;
        }

        boolean contains(double positionMs) {
            return positionMs >= startMs && positionMs < endMs;
        }

        JSONObject toJson() throws JSONException {
            JSONObject json = new JSONObject();
            json.put("kind", kind);
            json.put("startMs", startMs);
            json.put("endMs", endMs);
            return json;
        }
    }

    static final class LearningManifest {
        final int version;
        final String id;
        final String ownerId;
        final String title;
        final String mode;
        final List<PlaybackCue> cues;
        final List<LearningEntry> entries;
        final Map<String, AudioAssetDescriptor> assets;

        LearningManifest(
            int version,
            String id,
            String ownerId,
            String title,
            String mode,
            List<PlaybackCue> cues,
            List<LearningEntry> entries,
            Map<String, AudioAssetDescriptor> assets
        ) {
            this.version = version;
            this.id = id;
            this.ownerId = ownerId;
            this.title = title;
            this.mode = mode == null || mode.isEmpty() ? "notebook" : mode;
            this.cues = cues;
            this.entries = entries;
            this.assets = assets;
        }

        boolean isContinuous() {
            return "continuous".equals(mode);
        }

        void validate() throws LearningAudioError {
            if (version != 1 || id == null || id.isEmpty() || ownerId == null || ownerId.isEmpty() || entries.isEmpty()
                || entries.size() > 100_000) {
                throw new LearningAudioError("INVALID_MANIFEST", "收听清单为空、版本不支持或包含重复词条");
            }
            Set<String> ids = new HashSet<>();
            for (LearningEntry entry : entries) {
                if (entry.id == null || entry.id.isEmpty() || entry.title == null || entry.title.trim().isEmpty() || !ids.add(entry.id)) {
                    throw new LearningAudioError("INVALID_MANIFEST", "收听清单为空、版本不支持或包含重复词条");
                }
            }
            if (isContinuous()) {
                if (entries.size() != 1) throw new LearningAudioError("INVALID_MANIFEST", "连续听力清单只能包含一个篇章条目");
                String mediaId = continuousMediaAssetId();
                AudioAssetDescriptor asset = mediaId == null ? null : assets.get(mediaId);
                if (mediaId == null || asset == null || !mediaId.equals(asset.id)) {
                    throw new LearningAudioError("INVALID_MANIFEST", "连续听力清单缺少音频来源");
                }
                for (PlaybackCue cue : cues) {
                    if (cue.endMs < cue.startMs || cue.text == null || cue.text.trim().isEmpty()) {
                        throw new LearningAudioError("INVALID_MANIFEST", "连续听力句子时间轴无效");
                    }
                }
                return;
            }
            for (LearningEntry entry : entries) {
                for (String assetId : new String[] { entry.wordUsAssetId, entry.wordUkAssetId, entry.exampleAssetId }) {
                    if (assetId == null) continue;
                    AudioAssetDescriptor asset = assets.get(assetId);
                    if (asset == null || !assetId.equals(asset.id)) {
                        throw new LearningAudioError("INVALID_MANIFEST", "清单缺少音频来源：" + assetId);
                    }
                }
            }
        }

        String continuousMediaAssetId() {
            if (!isContinuous() || entries.isEmpty()) return null;
            LearningEntry entry = entries.get(0);
            if (entry.exampleAssetId != null) return entry.exampleAssetId;
            if (entry.wordUsAssetId != null) return entry.wordUsAssetId;
            return entry.wordUkAssetId;
        }

        Integer cueIndex(double positionMs) {
            if (cues.isEmpty()) return null;
            for (int i = 0; i < cues.size(); i++) {
                if (cues.get(i).contains(positionMs)) return i;
            }
            for (int i = cues.size() - 1; i >= 0; i--) {
                if (cues.get(i).startMs <= positionMs) return i;
            }
            return 0;
        }

        static LearningManifest fromJson(JSONObject json) throws LearningAudioError {
            try {
                JSONArray entryArray = json.optJSONArray("entries");
                JSONObject assetObject = json.optJSONObject("assets");
                if (entryArray == null || assetObject == null) {
                    throw new LearningAudioError("INVALID_MANIFEST", "收听清单为空、版本不支持或包含重复词条");
                }
                List<LearningEntry> entries = new ArrayList<>();
                for (int i = 0; i < entryArray.length(); i++) entries.add(LearningEntry.fromJson(entryArray.getJSONObject(i)));
                Map<String, AudioAssetDescriptor> assets = new HashMap<>();
                Iterator<String> keys = assetObject.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    assets.put(key, AudioAssetDescriptor.fromJson(assetObject.getJSONObject(key)));
                }
                List<PlaybackCue> cues = new ArrayList<>();
                JSONArray cueArray = json.optJSONArray("cues");
                if (cueArray != null) {
                    for (int i = 0; i < cueArray.length(); i++) cues.add(PlaybackCue.fromJson(cueArray.getJSONObject(i)));
                }
                LearningManifest manifest = new LearningManifest(
                    json.optInt("version", 0),
                    json.optString("id", ""),
                    json.optString("ownerId", ""),
                    json.optString("title", ""),
                    json.optString("mode", "notebook"),
                    cues,
                    entries,
                    assets
                );
                manifest.validate();
                return manifest;
            } catch (JSONException error) {
                throw new LearningAudioError("INVALID_MANIFEST", "收听清单为空、版本不支持或包含重复词条");
            }
        }
    }

    static String emptyToNull(String value) {
        if (value == null) return null;
        String trimmed = value.trim();
        return trimmed.isEmpty() || "null".equals(trimmed) ? null : value;
    }
}
