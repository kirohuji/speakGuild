package app.manyu.learningaudio;

public final class LearningAudioError extends Exception {
    public final String code;

    public LearningAudioError(String code, String message) {
        super(message);
        this.code = code;
    }
}
