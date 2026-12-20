/**
 * PitchScorer (0..600 points per sentence)
 * Continuous cents-based accuracy curve with zero artificial base floor:
 * - 0..10 cents:   extremely accurate (0.98..1.00)
 * - 10..25 cents:  very accurate (0.93..0.98)
 * - 25..50 cents:  basically accurate (0.82..0.93)
 * - 50..100 cents: noticeable deviation (0.55..0.82)
 * - >100 cents:    large deviation (smooth exponential decay toward 0)
 */
export function centsToAccuracy(absCents: number): number {
  if (!Number.isFinite(absCents) || absCents < 0) return 0;
  if (absCents <= 10) return 1.0 - (absCents / 10) * 0.02;
  if (absCents <= 25) return 0.98 - ((absCents - 10) / 15) * 0.05;
  if (absCents <= 50) return 0.93 - ((absCents - 25) / 25) * 0.11;
  if (absCents <= 100) return 0.82 - ((absCents - 50) / 50) * 0.27;
  if (absCents <= 180) return 0.55 - ((absCents - 100) / 80) * 0.29;
  if (absCents <= 300) return 0.26 - ((absCents - 180) / 120) * 0.19;
  return Math.max(0, 0.07 * Math.exp(-(absCents - 300) / 110));
}

export interface PitchScoreInput {
  pitchAccuracySum: number;
  pitchDurationWeight: number;
  contourSum: number;
  contourFrames: number;
  avgClarity: number; // 0..1
}

export function computePitchScore(input: PitchScoreInput): number {
  // No valid pitched frames matched against reference -> genuinely 0 (no fake base points)
  if (input.pitchDurationWeight < 0.03) {
    return 0;
  }

  const rawAccuracy = Math.max(0, Math.min(1, input.pitchAccuracySum / input.pitchDurationWeight));
  const contourScore =
    input.contourFrames > 0
      ? Math.max(0, Math.min(1, input.contourSum / input.contourFrames))
      : rawAccuracy;

  // Gentle confidence guard only for very noisy/unvoiced frames (< 0.35), never crushes real singing
  const clarityWeight =
    input.avgClarity <= 0
      ? 1.0
      : Math.max(0.55, Math.min(1.0, (input.avgClarity - 0.15) / 0.35));

  const blended = rawAccuracy * 0.85 + contourScore * 0.15;
  return Math.max(0, Math.min(600, Math.round(blended * clarityWeight * 600)));
}
