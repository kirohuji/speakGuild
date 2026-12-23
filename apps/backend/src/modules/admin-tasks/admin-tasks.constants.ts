export const ADMIN_CONTENT_QUEUE = 'admin-content';
export const VOCABULARY_IMPORT_QUEUE = 'vocabulary-csv-import';
export const VOCABULARY_CSV_IMPORT_JOB = 'vocabulary-csv-import';
export const VOCABULARY_MISSING_MEANING_ENRICH_JOB = 'vocabulary-missing-meaning-enrich';
export const VOCABULARY_DESCRIPTION_ENRICH_JOB = 'vocabulary-description-enrich';
export const VOCABULARY_POLISH_JOB = 'vocabulary-polish';
export const VOCABULARY_MEANING_OTHER_REWRITE_JOB = 'vocabulary-meaning-other-rewrite';
export const VOCABULARY_MEANING_POS_REWRITE_JOB = 'vocabulary-meaning-pos-rewrite';
export const VOCABULARY_MEANING_PRIORITY_REVIEW_JOB = 'vocabulary-meaning-priority-review';
export const VOCABULARY_LEARNER_CONTENT_REGENERATE_JOB = 'vocabulary-learner-content-regenerate';
export const VOCABULARY_BILINGUAL_DEFINITION_ENRICH_JOB = 'vocabulary-bilingual-definition-enrich';
export const VOCABULARY_DIFFICULTY_RECLASSIFY_JOB = 'vocabulary-difficulty-reclassify';
export const VOCABULARY_DICTIONARY_PRONUNCIATION_SYNC_JOB = 'vocabulary-dictionary-pronunciation-sync';
export const CHUNK_MISSING_MEANING_ENRICH_JOB = 'chunk-missing-meaning-enrich';
export const CHUNK_MEANING_REWRITE_JOB = 'chunk-meaning-rewrite';
export const PATTERN_MISSING_MEANING_ENRICH_JOB = 'pattern-missing-meaning-enrich';
export const LIBRARY_FIELD_BATCH_JOB = 'library-field-batch';
export const LIBRARY_FIELD_LABEL = {
  meaning: '中文释义',
  description: '讲解',
  examples: '例句',
  definition: '英文释义',
  pronunciation: '音标与发音',
  difficulty: '难度',
  dictionary: '词典',
} as const;
export const CONTENT_PREPARE_JOB = 'learning-package-content-prepare';
export const WARMUP_PIPELINE_GENERATE_JOB = 'warmup-pipeline-generate';
export const SCENE_TOPIC_BATCH_GENERATE_JOB = 'scene-topic-batch-generate';
export const SCRIPT_VIDEO_QUEUE = 'script-video-render';
export const SCRIPT_VIDEO_RENDER_JOB = 'script-video-render';
export const NARRATIVE_VIDEO_RENDER_JOB = 'narrative-video-render';
export const FILE_ASSET_INSPECT_JOB = 'file-asset-inspect';
export const FILE_ASSET_CLEANUP_JOB = 'file-asset-cleanup';
export const DICTIONARY_PRONUNCIATION_BATCH_REFRESH_JOB = 'dictionary-pronunciation-batch-refresh';
export const DICTIONARY_AUDIO_BATCH_GENERATE_JOB = 'dictionary-audio-batch-generate';
export const DICTIONARY_AUDIO_MIGRATE_TO_LIBRARY_JOB = 'dictionary-audio-migrate-to-library';
export const VOCABULARY_EXAMPLE_AUDIO_BATCH_GENERATE_JOB = 'vocabulary-example-audio-batch-generate';
export const LISTENING_PIPELINE_FROM_TEXT_JOB = 'listening-pipeline-from-text';
export const LISTENING_PIPELINE_FROM_AUDIO_JOB = 'listening-pipeline-from-audio';
export const LISTENING_TRANSLATE_TRANSCRIPT_JOB = 'listening-translate-transcript';
