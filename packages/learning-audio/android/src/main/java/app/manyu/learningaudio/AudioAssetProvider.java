package app.manyu.learningaudio;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

final class AudioAssetProvider {
    final File root;
    private final Map<String, File> verified = new ConcurrentHashMap<>();
    private final Map<String, Object> locks = new ConcurrentHashMap<>();
    private String leaseId;
    private final Set<String> leasedPaths = new HashSet<>();
    private volatile boolean cancelled;

    AudioAssetProvider(File root) {
        this.root = root.getAbsoluteFile();
    }

    static File containedFile(File root, String relativePath) throws LearningAudioError {
        if (relativePath == null || relativePath.isEmpty() || relativePath.startsWith("/") || relativePath.contains("://")) {
            throw new LearningAudioError("INVALID_PATH", "资源路径必须相对于应用数据目录");
        }
        String normalized = relativePath.replace('\\', '/');
        if (normalized.startsWith("/") || normalized.contains("://")) {
            throw new LearningAudioError("INVALID_PATH", "资源路径必须相对于应用数据目录");
        }
        File base = canonical(root);
        File current = base;
        for (String component : normalized.split("/")) {
            if (component.isEmpty() || ".".equals(component)) continue;
            if ("..".equals(component)) throw new LearningAudioError("INVALID_PATH", "资源路径超出应用数据目录");
            current = canonical(new File(current, component));
            String prefix = base.getPath() + File.separator;
            if (!current.getPath().equals(base.getPath()) && !current.getPath().startsWith(prefix)) {
                throw new LearningAudioError("INVALID_PATH", "资源路径超出应用数据目录");
            }
        }
        return current;
    }

    File resolve(LearningAudioModels.AudioAssetDescriptor asset) throws LearningAudioError {
        if (cancelled) throw new LearningAudioError("ASSET_UNAVAILABLE", "资源准备已取消");
        String key = asset.key();
        File cached = verified.get(key);
        if (cached != null && cached.isFile()) return cached;
        Object lock = locks.computeIfAbsent(key, ignored -> new Object());
        synchronized (lock) {
            cached = verified.get(key);
            if (cached != null && cached.isFile()) return cached;
            File url = materialize(asset);
            protect(url);
            verified.put(key, url);
            return url;
        }
    }

    void cancel() {
        cancelled = true;
        verified.clear();
    }

    synchronized void writeLease(String id, List<LearningAudioModels.AudioAssetDescriptor> assets) throws LearningAudioError {
        Set<String> paths = new HashSet<>();
        for (LearningAudioModels.AudioAssetDescriptor asset : assets) {
            if (asset.localRelativePath != null) paths.add(asset.localRelativePath);
            if (asset.archiveRelativePath != null) paths.add(asset.archiveRelativePath);
        }
        leaseId = id;
        leasedPaths.addAll(paths);
        persistLease();
    }

    synchronized void removeLease(String id) {
        if (id.equals(leaseId)) {
            leaseId = null;
            leasedPaths.clear();
        }
        File file = new File(root, "native-learning-audio/leases/" + safeKey(id) + ".json");
        if (file.exists()) file.delete();
    }

    static boolean isLeased(File root, String relativePath) {
        File directory = new File(root, "native-learning-audio/leases");
        File[] files = directory.listFiles();
        if (files == null) return false;
        for (File file : files) {
            try {
                JSONArray paths = new JSONArray(FileIo.readUtf8(file));
                for (int i = 0; i < paths.length(); i++) {
                    String path = paths.optString(i, "");
                    if (relativePath.endsWith("/") ? path.startsWith(relativePath) : path.equals(relativePath)) return true;
                }
            } catch (Exception ignored) {
            }
        }
        return false;
    }

    static String safeKey(String value) {
        return sha256Hex(value.getBytes(StandardCharsets.UTF_8));
    }

    private File materialize(LearningAudioModels.AudioAssetDescriptor asset) throws LearningAudioError {
        if (asset.localRelativePath != null) {
            File url = containedFile(root, asset.localRelativePath);
            if (url.isFile()) {
                try {
                    digest(url, asset.sha256);
                    return url;
                } catch (LearningAudioError ignored) {
                    // The retained ZIP can repair a stale local file.
                }
            }
        }
        File receiptFile = receiptFile(asset);
        if (receiptFile.isFile()) {
            try {
                JSONObject receipt = new JSONObject(FileIo.readUtf8(receiptFile));
                File url = containedFile(root, receipt.optString("relativePath", ""));
                if (url.isFile()) {
                    digest(url, asset.sha256 != null ? asset.sha256 : receipt.optString("sha256", null));
                    return url;
                }
            } catch (Exception ignored) {
            }
        }
        if (asset.archiveRelativePath == null || asset.archiveEntryPath == null) {
            throw new LearningAudioError("ASSET_MISSING", "未找到本地音频或离线包索引，请先下载对应学习包");
        }
        File archiveFile = containedFile(root, asset.archiveRelativePath);
        if (!archiveFile.isFile()) {
            throw new LearningAudioError("ASSET_ARCHIVE_MISSING", "本地学习包文件不存在，请重新下载该学习包");
        }
        String sourcePath = asset.archiveEntryPath.replace("\\", "/");
        if (sourcePath.startsWith("/") || containsParentSegment(sourcePath)) {
            throw new LearningAudioError("INVALID_PATH", "ZIP 条目路径无效");
        }
        File work = new File(root, "native-learning-audio/work");
        if (!work.exists() && !work.mkdirs()) throw new LearningAudioError("ASSET_UNAVAILABLE", "无法准备本地音频");
        File temporary = new File(work, UUID.randomUUID().toString());
        try (ZipFile zip = new ZipFile(archiveFile)) {
            ZipEntry entry = zip.getEntry(sourcePath);
            if (entry == null || entry.isDirectory()) {
                throw new LearningAudioError("ASSET_MISSING", "本地学习包缺少指定音频，请重新下载该学习包");
            }
            try (InputStream input = zip.getInputStream(entry); FileOutputStream output = new FileOutputStream(temporary)) {
                FileIo.copy(input, output);
            }
            String extension = extensionOf(sourcePath);
            return commit(temporary, asset, extension);
        } catch (LearningAudioError error) {
            throw error;
        } catch (Exception error) {
            throw new LearningAudioError("ASSET_MISSING", "本地学习包缺少指定音频，请重新下载该学习包");
        } finally {
            if (temporary.exists()) temporary.delete();
        }
    }

    private File commit(File source, LearningAudioModels.AudioAssetDescriptor asset, String extensionHint) throws LearningAudioError {
        String digest = digest(source, asset.sha256);
        String rawExtension = asset.fileExtension != null ? asset.fileExtension : extensionHint;
        String normalized = rawExtension == null ? "" : rawExtension.toLowerCase();
        String ext = isAllowedExtension(normalized) ? normalized : "mp3";
        String relative = "offline-assets/" + digest + "." + ext;
        File destination = containedFile(root, relative);
        File parent = destination.getParentFile();
        if (parent != null && !parent.exists()) parent.mkdirs();
        if (destination.isFile()) {
            try {
                digest(destination, digest);
            } catch (LearningAudioError ignored) {
                if (!source.renameTo(destination)) {
                    copy(source, destination);
                }
            }
        } else if (!source.renameTo(destination)) {
            copy(source, destination);
            try {
                digest(destination, digest);
            } catch (LearningAudioError error) {
                throw error;
            }
        }
        try {
            JSONObject receipt = new JSONObject();
            receipt.put("assetId", asset.id);
            receipt.put("revision", asset.revision);
            receipt.put("relativePath", relative);
            receipt.put("sha256", digest);
            File url = receiptFile(asset);
            File receiptParent = url.getParentFile();
            if (receiptParent != null && !receiptParent.exists()) receiptParent.mkdirs();
            FileIo.writeUtf8(url, receipt.toString());
        } catch (Exception error) {
            throw new LearningAudioError("ASSET_UNAVAILABLE", "无法写入本地音频索引");
        }
        return destination;
    }

    private File receiptFile(LearningAudioModels.AudioAssetDescriptor asset) {
        return new File(root, "native-learning-audio/receipts/" + safeKey(asset.key()) + ".json");
    }

    private synchronized void protect(File url) throws LearningAudioError {
        if (leaseId == null) return;
        String path = relativePath(root, url);
        if (leasedPaths.add(path)) persistLease();
    }

    private synchronized void persistLease() throws LearningAudioError {
        if (leaseId == null) return;
        try {
            File directory = new File(root, "native-learning-audio/leases");
            if (!directory.exists() && !directory.mkdirs()) throw new LearningAudioError("ASSET_UNAVAILABLE", "无法写入资源占用");
            JSONArray paths = new JSONArray();
            List<String> sorted = new ArrayList<>(leasedPaths);
            sorted.sort(String::compareTo);
            for (String path : sorted) paths.put(path);
            FileIo.writeUtf8(new File(directory, safeKey(leaseId) + ".json"), paths.toString());
        } catch (LearningAudioError error) {
            throw error;
        } catch (Exception error) {
            throw new LearningAudioError("ASSET_UNAVAILABLE", "无法写入资源占用");
        }
    }

    static String digest(File url, String expected) throws LearningAudioError {
        try (FileInputStream input = new FileInputStream(url)) {
            MessageDigest hash = MessageDigest.getInstance("SHA-256");
            byte[] buffer = new byte[128 * 1024];
            int read;
            while ((read = input.read(buffer)) != -1) hash.update(buffer, 0, read);
            String value = toHex(hash.digest());
            if (expected != null && !expected.isEmpty() && !value.equals(expected.toLowerCase())) {
                throw new LearningAudioError("ASSET_HASH_MISMATCH", "音频校验失败");
            }
            return value;
        } catch (LearningAudioError error) {
            throw error;
        } catch (Exception error) {
            throw new LearningAudioError("ASSET_MISSING", "未找到本地音频或离线包索引，请先下载对应学习包");
        }
    }

    private static String sha256Hex(byte[] data) {
        try {
            return toHex(MessageDigest.getInstance("SHA-256").digest(data));
        } catch (Exception error) {
            throw new IllegalStateException(error);
        }
    }

    private static String toHex(byte[] bytes) {
        StringBuilder builder = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) builder.append(String.format("%02x", value));
        return builder.toString();
    }

    private static String relativePath(File root, File file) throws LearningAudioError {
        try {
            String base = root.getCanonicalFile().getPath();
            String path = file.getCanonicalFile().getPath();
            String prefix = base.endsWith(File.separator) ? base : base + File.separator;
            if (!path.equals(base) && !path.startsWith(prefix)) {
                throw new LearningAudioError("INVALID_PATH", "资源路径超出应用数据目录");
            }
            String relative = path.equals(base) ? "" : path.substring(prefix.length());
            return relative.replace(File.separatorChar, '/');
        } catch (LearningAudioError error) {
            throw error;
        } catch (Exception error) {
            throw new LearningAudioError("INVALID_PATH", "资源路径超出应用数据目录");
        }
    }

    private static File canonical(File file) throws LearningAudioError {
        try {
            return file.getCanonicalFile();
        } catch (Exception error) {
            throw new LearningAudioError("INVALID_PATH", "资源路径超出应用数据目录");
        }
    }

    private static boolean containsParentSegment(String path) {
        for (String component : path.split("/")) {
            if ("..".equals(component)) return true;
        }
        return false;
    }

    private static boolean isAllowedExtension(String extension) {
        return "mp3".equals(extension) || "m4a".equals(extension) || "aac".equals(extension)
            || "wav".equals(extension) || "caf".equals(extension) || "mp4".equals(extension);
    }

    private static String extensionOf(String path) {
        int index = path.lastIndexOf('.');
        return index >= 0 ? path.substring(index + 1) : "mp3";
    }

    private static void copy(File source, File destination) throws LearningAudioError {
        try (FileInputStream input = new FileInputStream(source); FileOutputStream output = new FileOutputStream(destination)) {
            FileIo.copy(input, output);
        } catch (Exception error) {
            throw new LearningAudioError("ASSET_UNAVAILABLE", "无法写入本地音频");
        }
    }
}
