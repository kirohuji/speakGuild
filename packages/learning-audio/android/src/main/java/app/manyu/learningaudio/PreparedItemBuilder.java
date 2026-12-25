package app.manyu.learningaudio;

import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMetadataRetriever;
import android.os.Build;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

final class PreparedItemBuilder {
    interface DurationProbe {
        double durationMs(File file) throws LearningAudioError;
    }

    private final AudioAssetProvider provider;
    private final File root;
    private final DurationProbe probe;
    private final Map<String, PreparedLearningItem> cache = new LinkedHashMap<>();
    private final List<String> recentKeys = new ArrayList<>();

    PreparedItemBuilder(AudioAssetProvider provider, File root) {
        this(provider, root, PreparedItemBuilder::probeDurationMs);
    }

    PreparedItemBuilder(AudioAssetProvider provider, File root, DurationProbe probe) {
        this.provider = provider;
        this.root = root;
        this.probe = probe;
        File rendered = new File(root, "native-learning-audio/rendered");
        if (!rendered.exists()) rendered.mkdirs();
    }

    synchronized PreparedLearningItem build(
        LearningAudioModels.LearningEntry entry,
        Map<String, LearningAudioModels.AudioAssetDescriptor> assets,
        LearningAudioModels.PlaybackSettings settings,
        boolean includeTrailingGap
    ) throws LearningAudioError {
        settings.validate();
        List<TimelineRecipe.Source> sources = new ArrayList<>();
        List<File> files = new ArrayList<>();
        String wordId = "example".equals(settings.contentMode) ? null : entry.wordAssetId(settings.accent);
        String exampleId = "word".equals(settings.contentMode) ? null : entry.exampleAssetId;
        File word = resolve(wordId, assets);
        File example = resolve(exampleId, assets);
        if (word != null) {
            sources.add(new TimelineRecipe.Source("word", probe.durationMs(word)));
            files.add(word);
        }
        if (example != null) {
            sources.add(new TimelineRecipe.Source("example", probe.durationMs(example)));
            files.add(example);
        }
        TimelineRecipe.Result timeline = TimelineRecipe.build(sources, settings, includeTrailingGap);
        String key = cacheKey(entry, settings, files, includeTrailingGap);
        PreparedLearningItem cached = cache.get(key);
        if (cached != null) {
            recentKeys.remove(key);
            recentKeys.add(key);
            return cached;
        }
        List<PreparedLearningItem.Part> parts = new ArrayList<>();
        int spanIndex = 0;
        int repeats = settings.repeatCount == null ? 1 : settings.repeatCount;
        for (int repeat = 0; repeat < repeats; repeat++) {
            for (int index = 0; index < sources.size(); index++) {
                if (index > 0) {
                    LearningAudioModels.TimelineSpan gap = timeline.spans.get(spanIndex++);
                    double duration = gap.endMs - gap.startMs;
                    parts.add(new PreparedLearningItem.Part(
                        "gap", silenceFile((int) Math.round(duration)), duration, gap.startMs, gap.endMs, 1
                    ));
                }
                LearningAudioModels.TimelineSpan speech = timeline.spans.get(spanIndex++);
                parts.add(new PreparedLearningItem.Part(
                    speech.kind, files.get(index), sources.get(index).sourceDurationMs,
                    speech.startMs, speech.endMs, settings.speechRate
                ));
            }
            if (includeTrailingGap) {
                LearningAudioModels.TimelineSpan gap = timeline.spans.get(spanIndex++);
                double duration = gap.endMs - gap.startMs;
                parts.add(new PreparedLearningItem.Part(
                    "gap", silenceFile((int) Math.round(duration)), duration, gap.startMs, gap.endMs, 1
                ));
            }
        }
        PreparedLearningItem prepared = new PreparedLearningItem(entry, settings, timeline.spans, parts, timeline.durationMs, false);
        cache.put(key, prepared);
        recentKeys.add(key);
        while (recentKeys.size() > 6) cache.remove(recentKeys.remove(0));
        return prepared;
    }

    PreparedLearningItem buildContinuous(
        LearningAudioModels.LearningEntry entry,
        Map<String, LearningAudioModels.AudioAssetDescriptor> assets,
        LearningAudioModels.PlaybackSettings settings,
        String mediaAssetId
    ) throws LearningAudioError {
        settings.validate();
        LearningAudioModels.AudioAssetDescriptor asset = assets.get(mediaAssetId);
        if (asset == null) throw new LearningAudioError("INVALID_MANIFEST", "音频来源未登记");
        File url = provider.resolve(asset);
        double durationMs = probe.durationMs(url);
        if (durationMs <= 0) throw new LearningAudioError("UNSUPPORTED_AUDIO", "音频时长无效");
        List<LearningAudioModels.TimelineSpan> spans = new ArrayList<>();
        spans.add(new LearningAudioModels.TimelineSpan("example", 0, durationMs));
        List<PreparedLearningItem.Part> parts = new ArrayList<>();
        parts.add(new PreparedLearningItem.Part("example", url, durationMs, 0, durationMs, settings.speechRate));
        return new PreparedLearningItem(entry, settings, spans, parts, durationMs, true);
    }

    private File resolve(String id, Map<String, LearningAudioModels.AudioAssetDescriptor> assets) throws LearningAudioError {
        if (id == null) return null;
        LearningAudioModels.AudioAssetDescriptor asset = assets.get(id);
        if (asset == null) throw new LearningAudioError("INVALID_MANIFEST", "音频来源未登记");
        return provider.resolve(asset);
    }

    private File silenceFile(int durationMs) throws LearningAudioError {
        File file = new File(root, "native-learning-audio/silence-" + durationMs + "ms-v1.wav");
        if (file.isFile()) return file;
        File parent = file.getParentFile();
        if (parent != null && !parent.exists()) parent.mkdirs();
        try (FileOutputStream output = new FileOutputStream(file)) {
            output.write(makeSilenceWavMs(durationMs));
        } catch (Exception error) {
            throw new LearningAudioError("COMPOSITION_FAILED", "无法创建组合音轨");
        }
        return file;
    }

    private static String cacheKey(
        LearningAudioModels.LearningEntry entry,
        LearningAudioModels.PlaybackSettings settings,
        List<File> files,
        boolean includeTrailingGap
    ) {
        StringBuilder builder = new StringBuilder();
        builder.append(entry.id).append('|').append(settings.contentMode).append('|').append(settings.speechRate)
            .append('|').append(settings.itemGapMs).append('|').append(settings.repeatCount)
            .append('|').append(settings.wordExampleGapMs).append('|').append(includeTrailingGap);
        for (File file : files) builder.append('|').append(file.getAbsolutePath()).append(':').append(file.length()).append(':').append(file.lastModified());
        return AudioAssetProvider.safeKey(builder.toString());
    }

    static double probeDurationMs(File file) throws LearningAudioError {
        MediaExtractor extractor = new MediaExtractor();
        try {
            extractor.setDataSource(file.getAbsolutePath());
            for (int i = 0; i < extractor.getTrackCount(); i++) {
                MediaFormat format = extractor.getTrackFormat(i);
                String mime = format.getString(MediaFormat.KEY_MIME);
                if (mime != null && mime.startsWith("audio/") && format.containsKey(MediaFormat.KEY_DURATION)) {
                    long durationUs = format.getLong(MediaFormat.KEY_DURATION);
                    if (durationUs > 0) return durationUs / 1000d;
                }
            }
        } catch (Exception ignored) {
        } finally {
            extractor.release();
        }
        MediaMetadataRetriever retriever = new MediaMetadataRetriever();
        try {
            retriever.setDataSource(file.getAbsolutePath());
            String duration = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            if (duration != null) {
                double value = Double.parseDouble(duration);
                if (value > 0) return value;
            }
        } catch (Exception ignored) {
        } finally {
            if (Build.VERSION.SDK_INT >= 29) {
                try { retriever.release(); } catch (Exception ignored) {}
            }
        }
        throw new LearningAudioError("UNSUPPORTED_AUDIO", "文件中没有可读取的音轨");
    }

    static byte[] makeSilenceWavMs(int durationMs) {
        int samples = Math.max(0, durationMs) * 48;
        int byteCount = samples * 2;
        ByteBuffer buffer = ByteBuffer.allocate(44 + byteCount).order(ByteOrder.LITTLE_ENDIAN);
        buffer.put("RIFF".getBytes());
        buffer.putInt(36 + byteCount);
        buffer.put("WAVEfmt ".getBytes());
        buffer.putInt(16);
        buffer.putShort((short) 1);
        buffer.putShort((short) 1);
        buffer.putInt(48000);
        buffer.putInt(96000);
        buffer.putShort((short) 2);
        buffer.putShort((short) 16);
        buffer.put("data".getBytes());
        buffer.putInt(byteCount);
        buffer.put(new byte[byteCount]);
        return buffer.array();
    }

    static byte[] makeSilenceWav(int seconds) {
        return makeSilenceWavMs(Math.max(0, seconds) * 1000);
    }
}
