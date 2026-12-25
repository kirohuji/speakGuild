package app.manyu.learningaudio;

import androidx.media3.common.C;
import androidx.media3.common.ForwardingPlayer;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.Player;
import androidx.media3.exoplayer.ExoPlayer;

final class LearningAudioForwardingPlayer extends ForwardingPlayer {
    private final LearningPlaybackSession session;

    LearningAudioForwardingPlayer(ExoPlayer player, LearningPlaybackSession session) {
        super(player);
        this.session = session;
    }

    @Override
    public boolean hasNextMediaItem() {
        return true;
    }

    @Override
    public boolean hasPreviousMediaItem() {
        return true;
    }

    @Override
    public void seekToNext() {
        session.handleRemote("nextItem");
    }

    @Override
    public void seekToNextMediaItem() {
        session.handleRemote("nextItem");
    }

    @Override
    public void seekToPrevious() {
        session.handleRemote("previousItem");
    }

    @Override
    public void seekToPreviousMediaItem() {
        session.handleRemote("previousItem");
    }

    @Override
    public void seekTo(long positionMs) {
        session.handleRemoteSeek(positionMs);
    }

    @Override
    public void seekTo(int mediaItemIndex, long positionMs) {
        session.handleRemoteSeek(positionMs);
    }

    @Override
    public long getDuration() {
        return session.nowPlayingDurationMs();
    }

    @Override
    public long getContentDuration() {
        return session.nowPlayingDurationMs();
    }

    @Override
    public long getCurrentPosition() {
        return session.nowPlayingPositionMs();
    }

    @Override
    public long getContentPosition() {
        return session.nowPlayingPositionMs();
    }

    @Override
    public long getBufferedPosition() {
        return session.nowPlayingDurationMs();
    }

    @Override
    public long getContentBufferedPosition() {
        return session.nowPlayingDurationMs();
    }

    @Override
    public boolean isCurrentMediaItemSeekable() {
        return session.nowPlayingDurationMs() > 0;
    }

    @Override
    public MediaMetadata getMediaMetadata() {
        String title = session.nowPlayingTitle();
        return new MediaMetadata.Builder()
            .setTitle(title == null || title.isEmpty() ? "漫语町" : title)
            .setArtist("漫语町")
            .setDurationMs(session.nowPlayingDurationMs() > 0 ? session.nowPlayingDurationMs() : C.TIME_UNSET)
            .build();
    }

    @Override
    public void play() {
        session.handleRemote("play");
    }

    @Override
    public void pause() {
        session.handleRemote("pause");
    }

    @Override
    public Commands getAvailableCommands() {
        return super.getAvailableCommands().buildUpon()
            .add(Player.COMMAND_SEEK_TO_NEXT)
            .add(Player.COMMAND_SEEK_TO_PREVIOUS)
            .add(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
            .add(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
            .build();
    }
}
