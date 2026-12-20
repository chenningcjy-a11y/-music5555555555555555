export interface RhythmScoreInput {
  refFrames: number;
  refHitFrames: number;
  /** Frames where singer vocalized during genuine backing-track silence (NOT dense music missing FFT peak). */
  silentGapVoiceFrames: number;
  totalFrames: number;
  sungRatio: number;
  /** Onset timing difference in seconds (positive = late, negative = early). */
  onsetErrorSec?: number;
}

/**
 * RhythmScorer (0..250 points per sentence)
 * Measures active-window timing alignment and onset synchronization cleanly,
 * with zero false penalties when a dense mix momentarily lacks a single FFT peak.
 */
export function computeRhythmScore(input: RhythmScoreInput): number {
  if (input.totalFrames <= 0 || input.sungRatio <= 0.001) {
    return 0;
  }

  let baseRatio: number;
  if (input.refFrames >= 3) {
    baseRatio = Math.min(1, input.refHitFrames / input.refFrames);
  } else {
    baseRatio = Math.min(1, input.sungRatio * 1.25);
  }

  // Only penalize singing during truly silent gaps (intro / interlude / pause)
  const gapPenalty = Math.min(
    0.45,
    (input.silentGapVoiceFrames / Math.max(1, input.totalFrames)) * 0.8
  );

  // Smooth onset penalty: full credit within ±220ms, decaying cleanly to 0.25 at >= 1.2s early/late
  let onsetFactor = 1.0;
  if (input.onsetErrorSec !== undefined && Number.isFinite(input.onsetErrorSec)) {
    const absErr = Math.abs(input.onsetErrorSec);
    if (absErr > 0.22) {
      onsetFactor = Math.max(0.25, 1 - ((absErr - 0.22) / 0.98) * 0.75);
    }
  }

  const score = Math.max(0, baseRatio - gapPenalty) * onsetFactor * 250;
  return Math.max(0, Math.min(250, Math.round(score)));
}
