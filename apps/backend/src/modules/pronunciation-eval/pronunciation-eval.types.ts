export type PronunciationWordResult = {
  text: string;
  prob: number;
  start: number;
  end: number;
  omitted?: boolean;
};

export type PronunciationScoreResult = {
  prob: number;
  words: PronunciationWordResult[];
};

export type TencentSoeWord = {
  Word?: string;
  ReferenceWord?: string;
  PronAccuracy?: number;
  MemBeginTime?: number;
  MemEndTime?: number;
  MatchTag?: number;
};

export type TencentSoeResult = {
  SuggestedScore?: number;
  PronAccuracy?: number;
  Words?: TencentSoeWord[] | null;
};
