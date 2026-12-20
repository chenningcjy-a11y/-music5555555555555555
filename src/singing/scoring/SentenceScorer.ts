import { computePitchScore } from './PitchScorer';
import { computeRhythmScore } from './RhythmScorer';
import { computeStabilityScore } from './StabilityScorer';

export type SingingHitLabel = '完美' | '优秀' | '良好' | '加油' | '未演唱' | '无法评分' | '';

export interface SentenceDiagnostic {
  sentenceId: string;
  validFrameCount: number;
  invalidFrameCount: number;
  averagePitchConfidence: number;
  referencePitch: number;
  detectedPitch: number;
  averagePitchErrorCents: number;
  rhythmErrorMs: number;
  pitchScore: number;
  rhythmScore: number;
  stabilityScore: number;
  finalScore: number;
}

export interface SentenceAccumulator {
  lineIndex: number;
  text: string;
  startTime: number;
  endTime: number;
  pitchAccuracySum: number;
  pitchDurationWeight: number;
  pitchErrorCentsSum: number;
  pitchErrorCentsCount: number;
  refMidiSum: number;
  refMidiCount: number;
  userMidiSum: number;
  userMidiCount: number;
  contourSum: number;
  contourFrames: number;
  refFrames: number;
  refHitFrames: number;
  silentGapVoiceFrames: number;
  envelopeSum: number;
  envelopeFrames: number;
  steadinessSum: number;
  steadinessFrames: number;
  claritySum: number;
  clarityFrames: number;
  vibratoFrames: number;
  voiceFrames: number;
  invalidFrames: number;
  totalFrames: number;
  lastRms: number;
  lastUserMidi: number;
  lastRefMidi: number;
  firstVoiceTime: number | null;
  firstRefTime: number | null;
}

export interface SentenceScoreResult {
  lineIndex: number;
  text: string;
  /** Total score 0..1000 = pitchScore + rhythmScore + stabilityScore */
  score: number;
  pitchScore: number; // 0..600
  rhythmScore: number; // 0..250
  stabilityScore: number; // 0..150
  label: SingingHitLabel;
  sung: boolean;
  /** True when reference melody data existed for fair comparison */
  scorable: boolean;
  /** Active sung duration weight in seconds */
  durationWeight: number;
  diagnostic: SentenceDiagnostic;
}

export function createSentenceAccumulator(
  lineIndex: number,
  text: string,
  startTime = 0,
  endTime = 0
): SentenceAccumulator {
  return {
    lineIndex,
    text,
    startTime,
    endTime,
    pitchAccuracySum: 0,
    pitchDurationWeight: 0,
    pitchErrorCentsSum: 0,
    pitchErrorCentsCount: 0,
    refMidiSum: 0,
    refMidiCount: 0,
    userMidiSum: 0,
    userMidiCount: 0,
    contourSum: 0,
    contourFrames: 0,
    refFrames: 0,
    refHitFrames: 0,
    silentGapVoiceFrames: 0,
    envelopeSum: 0,
    envelopeFrames: 0,
    steadinessSum: 0,
    steadinessFrames: 0,
    claritySum: 0,
    clarityFrames: 0,
    vibratoFrames: 0,
    voiceFrames: 0,
    invalidFrames: 0,
    totalFrames: 0,
    lastRms: 0,
    lastUserMidi: 0,
    lastRefMidi: 0,
    firstVoiceTime: null,
    firstRefTime: null,
  };
}

export function scoreToHitLabel(score: number): SingingHitLabel {
  if (score >= 860) return '完美';
  if (score >= 720) return '优秀';
  if (score >= 550) return '良好';
  return '加油';
}

export function settleSentence(acc: SentenceAccumulator): SentenceScoreResult {
  const sungRatio = acc.totalFrames > 0 ? acc.voiceFrames / acc.totalFrames : 0;
  const sung = acc.voiceFrames >= 3 || sungRatio >= 0.08;
  const scorable = acc.refFrames >= 3;

  const avgConfidence =
    acc.clarityFrames > 0 ? Number((acc.claritySum / acc.clarityFrames).toFixed(3)) : 0;
  const avgRefPitch =
    acc.refMidiCount > 0 ? Number((acc.refMidiSum / acc.refMidiCount).toFixed(2)) : 0;
  const avgDetectedPitch =
    acc.userMidiCount > 0 ? Number((acc.userMidiSum / acc.userMidiCount).toFixed(2)) : 0;
  const avgPitchErrorCents =
    acc.pitchErrorCentsCount > 0
      ? Number((acc.pitchErrorCentsSum / acc.pitchErrorCentsCount).toFixed(1))
      : 0;
  const onsetErrorSec =
    acc.firstVoiceTime !== null && acc.firstRefTime !== null
      ? acc.firstVoiceTime - acc.firstRefTime
      : undefined;
  const rhythmErrorMs =
    onsetErrorSec !== undefined ? Math.round(onsetErrorSec * 1000) : 0;

  if (!sung) {
    const diagnostic: SentenceDiagnostic = {
      sentenceId: `line-${acc.lineIndex}`,
      validFrameCount: acc.voiceFrames,
      invalidFrameCount: acc.invalidFrames,
      averagePitchConfidence: avgConfidence,
      referencePitch: avgRefPitch,
      detectedPitch: avgDetectedPitch,
      averagePitchErrorCents: avgPitchErrorCents,
      rhythmErrorMs,
      pitchScore: 0,
      rhythmScore: 0,
      stabilityScore: 0,
      finalScore: 0,
    };
    return {
      lineIndex: acc.lineIndex,
      text: acc.text,
      score: 0,
      pitchScore: 0,
      rhythmScore: 0,
      stabilityScore: 0,
      label: '未演唱',
      sung: false,
      scorable,
      durationWeight: Math.max(0.5, acc.endTime - acc.startTime),
      diagnostic,
    };
  }

  const avgEnvelopeStability =
    acc.envelopeFrames > 0 ? acc.envelopeSum / acc.envelopeFrames : 0;
  const avgPitchSteadiness =
    acc.steadinessFrames > 0 ? acc.steadinessSum / acc.steadinessFrames : 0;

  const pitchScore = computePitchScore({
    pitchAccuracySum: acc.pitchAccuracySum,
    pitchDurationWeight: acc.pitchDurationWeight,
    contourSum: acc.contourSum,
    contourFrames: acc.contourFrames,
    avgClarity: avgConfidence,
  });

  const rhythmScore = computeRhythmScore({
    refFrames: acc.refFrames,
    refHitFrames: acc.refHitFrames,
    silentGapVoiceFrames: acc.silentGapVoiceFrames,
    totalFrames: acc.totalFrames,
    sungRatio,
    onsetErrorSec,
  });

  const stabilityScore = computeStabilityScore({
    avgEnvelopeStability,
    avgPitchSteadiness,
    avgClarity: avgConfidence,
    vibratoFrames: acc.vibratoFrames,
    totalVoicedFrames: acc.voiceFrames,
  });

  const finalScore = Math.max(0, Math.min(1000, pitchScore + rhythmScore + stabilityScore));

  const diagnostic: SentenceDiagnostic = {
    sentenceId: `line-${acc.lineIndex}`,
    validFrameCount: acc.voiceFrames,
    invalidFrameCount: acc.invalidFrames,
    averagePitchConfidence: avgConfidence,
    referencePitch: avgRefPitch,
    detectedPitch: avgDetectedPitch,
    averagePitchErrorCents: avgPitchErrorCents,
    rhythmErrorMs,
    pitchScore,
    rhythmScore,
    stabilityScore,
    finalScore,
  };

  return {
    lineIndex: acc.lineIndex,
    text: acc.text,
    score: finalScore,
    pitchScore,
    rhythmScore,
    stabilityScore,
    label: scorable ? scoreToHitLabel(finalScore) : '无法评分',
    sung: true,
    scorable,
    durationWeight: Math.max(0.8, acc.pitchDurationWeight + acc.voiceFrames * 0.016),
    diagnostic,
  };
}
