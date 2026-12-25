package app.manyu.learningaudio;

import java.util.ArrayList;
import java.util.List;

final class TimelineRecipe {
    static final class Source {
        final String kind;
        final double sourceDurationMs;

        Source(String kind, double sourceDurationMs) {
            this.kind = kind;
            this.sourceDurationMs = sourceDurationMs;
        }
    }

    static final class Result {
        final List<LearningAudioModels.TimelineSpan> spans;
        final double durationMs;

        Result(List<LearningAudioModels.TimelineSpan> spans, double durationMs) {
            this.spans = spans;
            this.durationMs = durationMs;
        }
    }

    private TimelineRecipe() {}

    static Result build(List<Source> sources, LearningAudioModels.PlaybackSettings settings, boolean includeTrailingGap)
        throws LearningAudioError {
        if (sources == null || sources.isEmpty()) {
            throw new LearningAudioError("NO_PLAYABLE_AUDIO", "当前词没有所选播放内容的音频");
        }
        List<LearningAudioModels.TimelineSpan> spans = new ArrayList<>();
        double cursor = 0;
        int repeats = settings.repeatCount == null ? 1 : settings.repeatCount;
        int wordExampleGap = settings.wordExampleGapMs == null ? 1000 : settings.wordExampleGapMs;
        for (int repeat = 0; repeat < repeats; repeat++) {
            for (int index = 0; index < sources.size(); index++) {
                if (index > 0) {
                    spans.add(new LearningAudioModels.TimelineSpan("gap", cursor, cursor + wordExampleGap));
                    cursor += wordExampleGap;
                }
                Source source = sources.get(index);
                if (source.sourceDurationMs <= 0) {
                    throw new LearningAudioError("UNSUPPORTED_AUDIO", "音频时长无效");
                }
                double scaled = source.sourceDurationMs / settings.speechRate;
                spans.add(new LearningAudioModels.TimelineSpan(source.kind, cursor, cursor + scaled));
                cursor += scaled;
            }
            if (includeTrailingGap) {
                spans.add(new LearningAudioModels.TimelineSpan("gap", cursor, cursor + settings.itemGapMs));
                cursor += settings.itemGapMs;
            }
        }
        return new Result(spans, cursor);
    }
}
