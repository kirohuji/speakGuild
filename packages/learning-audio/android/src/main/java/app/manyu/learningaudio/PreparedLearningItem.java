package app.manyu.learningaudio;

import java.io.File;
import java.util.ArrayList;
import java.util.List;

final class PreparedLearningItem {
    static final class Part {
        final String kind;
        final File file;
        final double sourceDurationMs;
        final double timelineStartMs;
        final double timelineEndMs;
        final double speed;

        Part(String kind, File file, double sourceDurationMs, double timelineStartMs, double timelineEndMs, double speed) {
            this.kind = kind;
            this.file = file;
            this.sourceDurationMs = sourceDurationMs;
            this.timelineStartMs = timelineStartMs;
            this.timelineEndMs = timelineEndMs;
            this.speed = speed;
        }
    }

    final LearningAudioModels.LearningEntry entry;
    final LearningAudioModels.PlaybackSettings settings;
    final List<LearningAudioModels.TimelineSpan> spans;
    final List<Part> parts;
    final double durationMs;
    final boolean continuous;

    PreparedLearningItem(
        LearningAudioModels.LearningEntry entry,
        LearningAudioModels.PlaybackSettings settings,
        List<LearningAudioModels.TimelineSpan> spans,
        List<Part> parts,
        double durationMs,
        boolean continuous
    ) {
        this.entry = entry;
        this.settings = settings;
        this.spans = spans;
        this.parts = parts;
        this.durationMs = durationMs;
        this.continuous = continuous;
    }

    String phase(double positionMs) {
        for (LearningAudioModels.TimelineSpan span : spans) {
            if (span.contains(positionMs)) return span.kind;
        }
        return positionMs >= durationMs && !spans.isEmpty() ? spans.get(spans.size() - 1).kind : null;
    }

    Part partAt(double positionMs) {
        for (Part part : parts) {
            if (positionMs >= part.timelineStartMs && positionMs < part.timelineEndMs) return part;
        }
        return parts.isEmpty() ? null : parts.get(parts.size() - 1);
    }

    List<File> files() {
        List<File> files = new ArrayList<>();
        for (Part part : parts) files.add(part.file);
        return files;
    }
}
