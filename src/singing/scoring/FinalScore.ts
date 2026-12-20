import { SentenceScoreResult } from './SentenceScorer';

export type SingingGrade = 'SSS' | 'S' | 'A' | 'B' | 'C';

export interface SingingBestRecord {
  trackId: string;
  bestScore: number;
  grade: SingingGrade;
  updatedAt: number;
}

export interface FinalScoreSummary {
  trackId: string;
  totalScore: number; // 0..1000
  grade: SingingGrade;
  pitchScore: number; // 0..100 (normalized average for progress bar display)
  rhythmScore: number; // 0..100
  breathScore: number; // 0..100 (stability)
  pitchRawAvg: number; // 0..600
  rhythmRawAvg: number; // 0..250
  stabilityRawAvg: number; // 0..150
  totalSentences: number;
  validSentences: number;
  missedSentences: number;
  bestSentence: SentenceScoreResult | null;
  worstSentence: SentenceScoreResult | null;
  maxCombo: number;
  sangSeconds: number;
  comment: string;
  pitchComment: string;
  rhythmComment: string;
  breathComment: string;
  bestScore: number;
  isNewBest: boolean;
}

const STORAGE_KEY = 'lumina_karaoke_best_v1';

export function loadAllSingingBests(): Record<string, SingingBestRecord> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, SingingBestRecord>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function getSingingBestForTrack(trackId: string): SingingBestRecord | null {
  return loadAllSingingBests()[trackId] || null;
}

export function saveSingingBestForTrack(
  trackId: string,
  score: number,
  grade: SingingGrade
): { bestScore: number; isNewBest: boolean } {
  const clamped = Math.max(0, Math.min(1000, Math.round(score)));
  const all = loadAllSingingBests();
  const prev = all[trackId];
  const isNewBest = !prev || clamped > prev.bestScore;
  const bestScore = isNewBest ? clamped : prev.bestScore;

  if (isNewBest) {
    all[trackId] = { trackId, bestScore: clamped, grade, updatedAt: Date.now() };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
    } catch {
      // ignore quota errors
    }
  }
  return { bestScore, isNewBest };
}

export function scoreToGrade(score: number): SingingGrade {
  if (score >= 930) return 'SSS';
  if (score >= 850) return 'S';
  if (score >= 720) return 'A';
  if (score >= 580) return 'B';
  return 'C';
}

export function buildFinalScoreSummary(params: {
  trackId: string;
  sentences: SentenceScoreResult[];
  maxCombo: number;
  sangSeconds: number;
}): FinalScoreSummary {
  const { trackId, sentences, maxCombo, sangSeconds } = params;
  const sungList = sentences.filter((s) => s.sung);
  const missedCount = sentences.length - sungList.length;

  let pitchRawAvg = 0;
  let rhythmRawAvg = 0;
  let stabilityRawAvg = 0;
  let totalScore = 0;

  if (sentences.length > 0 && sungList.length > 0) {
    // Duration-weighted average across ALL sentences (missed lines count as 0 for fairness)
    const totalWeight = sentences.reduce((acc, s) => acc + Math.max(0.5, s.durationWeight), 0);
    totalScore = Math.round(
      sentences.reduce((acc, s) => acc + s.score * Math.max(0.5, s.durationWeight), 0) /
        Math.max(0.5, totalWeight)
    );
    pitchRawAvg = Math.round(
      sungList.reduce((acc, s) => acc + s.pitchScore, 0) / sungList.length
    );
    rhythmRawAvg = Math.round(
      sungList.reduce((acc, s) => acc + s.rhythmScore, 0) / sungList.length
    );
    stabilityRawAvg = Math.round(
      sungList.reduce((acc, s) => acc + s.stabilityScore, 0) / sungList.length
    );
  }

  const clampedTotal = Math.max(0, Math.min(1000, totalScore));
  const grade = scoreToGrade(clampedTotal);

  const pitchPct = Math.round((pitchRawAvg / 600) * 100);
  const rhythmPct = Math.round((rhythmRawAvg / 250) * 100);
  const stabilityPct = Math.round((stabilityRawAvg / 150) * 100);

  const sortedByScore = [...sungList].sort((a, b) => b.score - a.score);
  const bestSentence = sortedByScore[0] || null;
  const worstSentence =
    sortedByScore.length > 1 ? sortedByScore[sortedByScore.length - 1] : null;

  const pitchComment =
    pitchPct >= 86
      ? '音高控制精准稳定，旋律走向把握得非常细腻。'
      : pitchPct >= 68
      ? '大部分乐句音准在线，副歌高音处可再放松喉部微调。'
      : '建议多听一遍原曲旋律线，先放慢跟唱熟悉主音走向。';

  const rhythmComment =
    rhythmPct >= 86
      ? '咬字与拍点契合极佳，起落干脆利落。'
      : rhythmPct >= 68
      ? '整体节奏感不错，个别换气后的起拍可以再提前半拍。'
      : '可紧盯中间歌词高亮切换节奏，跟着鼓点稳步进入每一句。';

  const breathComment =
    stabilityPct >= 86
      ? '音量饱满平稳，长音气息充沛有张力。'
      : stabilityPct >= 68
      ? '发声比较自然，遇到长乐句时注意提前深吸气。'
      : '可适当靠近麦克风并保持均匀吐气，让声音更连贯稳定。';

  const commentMap: Record<SingingGrade, string> = {
    SSS: '殿堂级发挥！情感与技巧俱佳，这首歌简直为你量身打造。',
    S: '惊艳演绎！音准节奏都保持在高水准，非常有舞台感染力。',
    A: '表现很棒！整体流畅动听，再多磨合几遍轻松冲击 S 级。',
    B: '渐入佳境！已经掌握了歌曲的基本韵律，继续加油。',
    C: '勇敢开唱就是好开始，熟悉旋律与换气后再来挑战一次吧。',
  };

  const { bestScore, isNewBest } = saveSingingBestForTrack(trackId, clampedTotal, grade);

  return {
    trackId,
    totalScore: clampedTotal,
    grade,
    pitchScore: pitchPct,
    rhythmScore: rhythmPct,
    breathScore: stabilityPct,
    pitchRawAvg,
    rhythmRawAvg,
    stabilityRawAvg,
    totalSentences: sentences.length,
    validSentences: sungList.length,
    missedSentences: missedCount,
    bestSentence,
    worstSentence,
    maxCombo,
    sangSeconds: Math.max(0, Math.round(sangSeconds)),
    comment: commentMap[grade],
    pitchComment,
    rhythmComment,
    breathComment,
    bestScore,
    isNewBest,
  };
}
