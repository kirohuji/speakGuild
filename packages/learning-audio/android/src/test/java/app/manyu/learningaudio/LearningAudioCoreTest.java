package app.manyu.learningaudio;

import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

public class LearningAudioCoreTest {
    private File root;

    @Before
    public void setUp() throws Exception {
        root = Files.createTempDirectory("learning-audio-tests").toFile();
    }

    @After
    public void tearDown() {
        deleteRecursively(root);
    }

    @Test
    public void compositionUsesScaledSpeechAndUnscaledGaps() throws Exception {
        LearningAudioModels.PlaybackSettings settings = new LearningAudioModels.PlaybackSettings();
        settings.speechRate = 1.5;
        TimelineRecipe.Result result = TimelineRecipe.build(
            List.of(new TimelineRecipe.Source("word", 800), new TimelineRecipe.Source("example", 3200)),
            settings,
            true
        );
        assertEquals(List.of("word", "gap", "example", "gap"), result.spans.stream().map(span -> span.kind).toList());
        assertEquals((0.8 / 1.5 + 1 + 3.2 / 1.5 + 2) * 1000, result.durationMs, 2);
        for (LearningAudioModels.TimelineSpan span : result.spans) {
            if ("gap".equals(span.kind)) {
                assertEquals(span.startMs < 2000 ? 1000 : 2000, span.endMs - span.startMs, 2);
            }
        }
    }

    @Test
    public void wordOnlyHasNoInternalGap() throws Exception {
        LearningAudioModels.PlaybackSettings settings = new LearningAudioModels.PlaybackSettings();
        settings.contentMode = "word";
        TimelineRecipe.Result word = TimelineRecipe.build(List.of(new TimelineRecipe.Source("word", 800)), settings, true);
        assertEquals(List.of("word", "gap"), word.spans.stream().map(span -> span.kind).toList());
        assertEquals(2800, word.durationMs, 2);
        try {
            TimelineRecipe.build(List.of(), settings, true);
            fail("A missing selected role must not create a silence-only loop");
        } catch (LearningAudioError error) {
            assertEquals("NO_PLAYABLE_AUDIO", error.code);
        }
    }

    @Test
    public void invalidPathsHashesAndManifestAreRejected() throws Exception {
        try {
            AudioAssetProvider.containedFile(root, "../outside.wav");
            fail("Parent paths must be rejected");
        } catch (LearningAudioError error) {
            assertEquals("INVALID_PATH", error.code);
        }
        File source = new File(root, "invalid.wav");
        Files.write(source.toPath(), PreparedItemBuilder.makeSilenceWav(1));
        try {
            new AudioAssetProvider(root).resolve(new LearningAudioModels.AudioAssetDescriptor(
                "invalid", "1", "0".repeat(64), "wav", "invalid.wav", null, null
            ));
            fail("A corrupt source must never be returned");
        } catch (LearningAudioError ignored) {
        }
        JSONObject json = new JSONObject("""
            {"version":1,"id":"m","ownerId":"u","title":"t",
             "entries":[{"id":"one","title":"hello","wordUsAssetId":"unknown"}],
             "assets":{}}
            """);
        try {
            LearningAudioModels.LearningManifest.fromJson(json);
            fail("Manifest missing assets must fail");
        } catch (LearningAudioError error) {
            assertEquals("INVALID_MANIFEST", error.code);
        }
        LearningAudioModels.PlaybackSettings settings = new LearningAudioModels.PlaybackSettings();
        settings.speechRate = 0;
        try {
            settings.validate();
            fail("Unsupported speech rate must fail");
        } catch (LearningAudioError error) {
            assertEquals("INVALID_SETTINGS", error.code);
        }
    }

    @Test
    public void archiveMaterializesOnlyRequestedEntryAndCanReuseReceiptOffline() throws Exception {
        File source = new File(root, "source.wav");
        byte[] bytes = PreparedItemBuilder.makeSilenceWav(1);
        Files.write(source.toPath(), bytes);
        File archive = new File(root, "pack.zip");
        try (ZipOutputStream zip = new ZipOutputStream(Files.newOutputStream(archive.toPath()))) {
            zip.putNextEntry(new ZipEntry("audio/word.wav"));
            zip.write(bytes);
            zip.closeEntry();
            zip.putNextEntry(new ZipEntry("audio/unused.wav"));
            zip.write(PreparedItemBuilder.makeSilenceWav(1));
            zip.closeEntry();
        }
        String digest = AudioAssetProvider.digest(source, null);
        LearningAudioModels.AudioAssetDescriptor descriptor = new LearningAudioModels.AudioAssetDescriptor(
            "zipped", "1", digest, "wav", null, "pack.zip", "audio/word.wav"
        );
        AudioAssetProvider provider = new AudioAssetProvider(root);
        File one = provider.resolve(descriptor);
        File two = provider.resolve(descriptor);
        assertEquals(one.getCanonicalPath(), two.getCanonicalPath());
        assertTrue(one.isFile());
        File[] files = new File(root, "offline-assets").listFiles();
        assertEquals(1, files == null ? 0 : files.length);
        assertTrue(archive.delete());
        File reused = new AudioAssetProvider(root).resolve(descriptor);
        assertEquals(one.getCanonicalPath(), reused.getCanonicalPath());
    }

    @Test
    public void loopModesAndLeases() throws Exception {
        LearningAudioModels.PlaybackSettings settings = new LearningAudioModels.PlaybackSettings();
        assertEquals(null, settings.successor(2, 3));
        settings.loopMode = "all";
        assertEquals(Integer.valueOf(0), settings.successor(2, 3));
        settings.loopMode = "item";
        assertEquals(Integer.valueOf(1), settings.successor(1, 3));
        AudioAssetProvider provider = new AudioAssetProvider(root);
        provider.writeLease("session", List.of(new LearningAudioModels.AudioAssetDescriptor(
            "one", "1", null, "wav", "offline-assets/one.wav", "pack.zip", "one.wav"
        )));
        assertTrue(AudioAssetProvider.isLeased(root, "pack.zip"));
        provider.removeLease("session");
        assertFalse(AudioAssetProvider.isLeased(root, "pack.zip"));
    }

    private static void deleteRecursively(File file) {
        if (file == null || !file.exists()) return;
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) deleteRecursively(child);
        }
        file.delete();
    }
}
