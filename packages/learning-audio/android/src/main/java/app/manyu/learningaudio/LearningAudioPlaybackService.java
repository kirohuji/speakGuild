package app.manyu.learningaudio;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.media.AudioManager;
import android.os.Build;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.media3.session.DefaultMediaNotificationProvider;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;

public class LearningAudioPlaybackService extends MediaSessionService {
    private static final int NOTIFICATION_ID = 1001;
    private static final String CHANNEL_ID = "manyu_learning_audio";
    private android.content.BroadcastReceiver noisyReceiver;

    @Override
    public void onCreate() {
        super.onCreate();
        // Promote immediately so startForegroundService cannot time out, then let
        // Media3 replace this placeholder with the MediaStyle notification.
        promoteToForeground();
        setMediaNotificationProvider(new DefaultMediaNotificationProvider(this));
        attachSession();
        noisyReceiver = new android.content.BroadcastReceiver() {
            @Override
            public void onReceive(android.content.Context context, Intent intent) {
                if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) {
                    LearningPlaybackSession session = LearningPlaybackSession.peek();
                    if (session != null) session.onBecomingNoisy();
                }
            }
        };
        IntentFilter filter = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(noisyReceiver, filter, RECEIVER_NOT_EXPORTED);
        else registerReceiver(noisyReceiver, filter);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        attachSession();
        return super.onStartCommand(intent, flags, startId);
    }

    @Nullable
    @Override
    public MediaSession onGetSession(MediaSession.ControllerInfo controllerInfo) {
        MediaSession session = LearningPlaybackSession.shared(this).mediaSession();
        attachSession();
        return session;
    }

    @Override
    public void onDestroy() {
        if (noisyReceiver != null) {
            try { unregisterReceiver(noisyReceiver); } catch (Exception ignored) {}
            noisyReceiver = null;
        }
        super.onDestroy();
    }

    private void attachSession() {
        MediaSession session = LearningPlaybackSession.shared(this).mediaSession();
        if (!isSessionAdded(session)) addSession(session);
    }

    private void promoteToForeground() {
        ensureChannel();
        Intent launch = getPackageManager().getLaunchIntentForPackage(getPackageName());
        PendingIntent contentIntent = null;
        if (launch != null) {
            launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
            int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 23) pendingFlags |= PendingIntent.FLAG_IMMUTABLE;
            contentIntent = PendingIntent.getActivity(this, 0, launch, pendingFlags);
        }
        int icon = getApplicationInfo().icon;
        Notification notification = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("漫语町")
            .setContentText("正在收听")
            .setSmallIcon(icon != 0 ? icon : android.R.drawable.ic_media_play)
            .setContentIntent(contentIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .build();
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            "收听播放",
            NotificationManager.IMPORTANCE_LOW
        );
        channel.setShowBadge(false);
        manager.createNotificationChannel(channel);
    }
}
