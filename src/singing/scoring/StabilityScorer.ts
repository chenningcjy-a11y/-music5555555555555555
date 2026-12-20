export interface StabilityScoreInput {
  avgEnvelopeStability: number; // 0..1 (smooth volume control)
  avgPitchSteadiness: number; // 0..1 (sustained notes vs sudden jumps)
  avgClarity: number; // 0..1 (harmonic periodicity)
  vibratoFrames: number;
  totalVoicedFrames: number;
}

/**
 * StabilityScorer (0..150 points per sentence)
 * True dynamic range without artificial base floors:
 * - Steady sustained singing with natural vibrato -> ~125..150 / 150
 * - Moderately uneven singing -> ~70..110 / 150
 * - Erratic/choppy/off-key jumps -> ~15..55 / 150
 * - Zero voice -> 0 / 150
 */
export function computeStabilityScore(input: StabilityScoreInput): number {
  if (input.totalVoicedFrames <= 0) {
    return 0;
  }

  const env = Math.max(0, Math.min(1, input.avgEnvelopeStability));
  const steady = Math.max(0, Math.min(1, input.avgPitchSteadiness));
  const clarity = Math.max(0, Math.min(1, input.avgClarity));

  const vibratoBonus =
    input.totalVoicedFrames >= 6 && input.vibratoFrames / input.totalVoicedFrames > 0.08
      ? 0.08
      : 0;

  const combined = Math.max(
    0,
    Math.min(1, env * 0.32 + steady * 0.42 + clarity * 0.26 + vibratoBonus)
  );

  return Math.max(0, Math.min(150, Math.round(combined * 150)));
}
