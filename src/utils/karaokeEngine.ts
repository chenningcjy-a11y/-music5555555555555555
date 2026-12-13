export type KaraokeGrade = 'SSS' | 'S' | 'A' | 'B' | 'C';

export type KaraokeHitLabel = '完美' | '优秀' | '良好' | '加油' | '';

export interface KaraokeBestRecord {
  trackId: string;
  bestScore: number;
  grade: KaraokeGrade;
  updatedAt: number;
}

export interface KaraokeLineResult {
  lineIndex: number;
  text: string;
  score: number; // 0..1000 for this line
  pitchScore: number; // 0..100
  rhythmScore: number; // 0..100
  breathScore: number; // 0..100
  label: KaraokeHitLabel;
  pointsAdded: number; // same 0..1000 score for display consistency
  sung: boolean;
}

export interface KaraokeSummary {
  trackId: string;
  totalScore: number; // 0..1000
  grade: KaraokeGrade;
  pitchScore: number; // 0..100
  rhythmScore: number; // 0..100
  breathScore: number; // 0..100
  maxCombo: number;
  sangSeconds: number;
  comment: string;
  pitchComment: string;
  rhythmComment: string;
  breathComment: string;
  bestScore: number;
  isNewBest: boolean;
  demoMode: boolean;
}

const STORAGE_KEY = 'lumina_karaoke_best_v1';

export function loadAllKaraokeBests(): Record<string, KaraokeBestRecord> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, KaraokeBestRecord>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function getKaraokeBestForTrack(trackId: string): KaraokeBestRecord | null {
  const all = loadAllKaraokeBests();
  return all[trackId] || null;
}

export function saveKaraokeBestForTrack(
  trackId: string,
  score: number,
  grade: KaraokeGrade
): { bestScore: number; isNewBest: boolean } {
  const clamped = Math.max(0, Math.min(1000, Math.round(score)));
  const all = loadAllKaraokeBests();
  const prev = all[trackId];
  const isNewBest = !prev || clamped > prev.bestScore;
  const bestScore = isNewBest ? clamped : prev.bestScore;

  if (isNewBest) {
    all[trackId] = {
      trackId,
      bestScore: clamped,
      grade,
      updatedAt: Date.now(),
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
    } catch {
      // Ignore storage quota errors
    }
  }

  return { bestScore, isNewBest };
}

/**
 * YIN fundamental frequency estimator (de Cheveigné & Kawahara, 2002).
 * Removes DC offset, computes the Cumulative Mean Normalized Difference Function (CMNDF),
 * and selects the FIRST local minimum below threshold to eliminate octave-down lockups
 * and flat stuck-channel pitch bugs.
 */
export function detectPitchAndEnergy(
  buffer: Float32Array,
  sampleRate: number,
  options?: { rmsThreshold?: number; minCorr?: number }
): { freqHz: number; rms: number; clarity: number; hasEnergy: boolean } {
  const rmsThreshold = options?.rmsThreshold ?? 0.015;
  // Convert legacy minCorr (0..1, higher = stricter) into YIN threshold (0..1, lower = stricter)
  const yinThreshold = Math.max(0.12, Math.min(0.32, 1 - (options?.minCorr ?? 0.72) + 0.06));
  const n = buffer.length;

  if (n < 512 || !sampleRate) {
    return { freqHz: 0, rms: 0, clarity: 0, hasEnergy: false };
  }

  // 1. Remove DC offset so mic bias never locks onto a constant low frequency
  let mean = 0;
  for (let i = 0; i < n; i++) mean += buffer[i];
  mean /= n;

  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const v = buffer[i] - mean;
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / n);
  if (rms < rmsThreshold) {
    return { freqHz: 0, rms, clarity: 0, hasEnergy: false };
  }

  const minFreq = 75;
  const maxFreq = 1100;
  const minTau = Math.max(2, Math.floor(sampleRate / maxFreq));
  const maxTau = Math.min(Math.floor(n / 2) - 2, Math.floor(sampleRate / minFreq));
  const windowSize = Math.min(1024, n - maxTau - 1);

  if (windowSize < 128 || maxTau <= minTau + 4) {
    return { freqHz: 0, rms, clarity: 0, hasEnergy: rms >= rmsThreshold * 1.15 };
  }

  // 2. Difference function d(tau) on DC-removed signal
  const cmndf = new Float32Array(maxTau + 1);
  cmndf[0] = 1;
  let runningSum = 0;

  for (let tau = 1; tau <= maxTau; tau++) {
    let diffSum = 0;
    // Stride-2 inside window keeps YIN fast at 60fps with full lag resolution
    for (let i = 0; i < windowSize; i += 2) {
      const a = buffer[i] - mean;
      const b = buffer[i + tau] - mean;
      const d = a - b;
      diffSum += d * d;
    }
    runningSum += diffSum;
    cmndf[tau] = runningSum > 1e-8 ? (diffSum * tau) / runningSum : 1;
  }

  // 3. First-minimum absolute threshold search (prevents subharmonic / low-channel lockup)
  let bestTau = -1;
  for (let tau = minTau; tau < maxTau; tau++) {
    if (cmndf[tau] < yinThreshold) {
      // Walk to the exact local valley bottom
      while (tau + 1 < maxTau && cmndf[tau + 1] < cmndf[tau]) {
        tau++;
      }
      bestTau = tau;
      break;
    }
  }

  // Fallback: global minimum if still reasonably periodic (catches softer/breathy singing)
  let globalMinTau = -1;
  let globalMinVal = 1;
  if (bestTau < 0) {
    for (let tau = minTau; tau < maxTau; tau++) {
      if (cmndf[tau] < globalMinVal) {
        globalMinVal = cmndf[tau];
        globalMinTau = tau;
      }
    }
    if (globalMinTau >= 0 && globalMinVal < 0.42) {
      bestTau = globalMinTau;
    }
  }

  if (bestTau < 0) {
    return {
      freqHz: 0,
      rms,
      clarity: Math.max(0, 1 - globalMinVal),
      hasEnergy: rms >= rmsThreshold * 1.15,
    };
  }

  // 4. Parabolic interpolation around bestTau for sub-cent frequency accuracy
  const s0 = cmndf[Math.max(minTau, bestTau - 1)];
  const s1 = cmndf[bestTau];
  const s2 = cmndf[Math.min(maxTau, bestTau + 1)];
  const denom = s0 - 2 * s1 + s2;
  const shift = Math.abs(denom) > 1e-6 ? (0.5 * (s0 - s2)) / denom : 0;
  const refinedTau = Math.max(minTau, bestTau + Math.max(-0.5, Math.min(0.5, shift)));

  const freqHz = sampleRate / refinedTau;
  const clarity = Math.max(0, Math.min(1, 1 - s1));

  if (!Number.isFinite(freqHz) || freqHz < minFreq || freqHz > maxFreq) {
    return { freqHz: 0, rms, clarity: 0, hasEnergy: rms >= rmsThreshold * 1.15 };
  }

  return {
    freqHz,
    rms,
    clarity,
    hasEnergy: true,
  };
}

export function hzToMidi(hz: number): number {
  if (!Number.isFinite(hz) || hz <= 20) return 0;
  return 69 + 12 * Math.log2(hz / 440);
}

/**
 * Octave-folded semitone distance (0..6) so any comfortable vocal octave scores fairly.
 */
export function foldedSemitoneDistance(midiA: number, midiB: number): number {
  if (midiA <= 0 || midiB <= 0) return 6;
  const diff = Math.abs(midiA - midiB) % 12;
  return diff > 6 ? 12 - diff : diff;
}

/**
 * Strict, professional vocal pitch accuracy curve (0..1) modeled on cents deviation.
 * - <= 0.30 semitones (±30 cents): 0.94..1.00 (studio-level lock)
 * - 0.30..0.65 semitones: 0.80..0.94 (solid singing pitch)
 * - 0.65..1.10 semitones: 0.58..0.80 (slightly sharp/flat)
 * - 1.10..1.80 semitones: 0.32..0.58 (noticeably off-pitch)
 * - 1.80..3.00 semitones: 0.10..0.32 (off-key)
 * - > 3.00 semitones: 0.00..0.10 (wrong note / speaking)
 */
export function pitchDistanceToAccuracy(semitoneDist: number): number {
  if (!Number.isFinite(semitoneDist) || semitoneDist < 0) return 0;
  if (semitoneDist <= 0.3) return 1.0 - (semitoneDist / 0.3) * 0.06;
  if (semitoneDist <= 0.65) return 0.94 - ((semitoneDist - 0.3) / 0.35) * 0.14;
  if (semitoneDist <= 1.1) return 0.8 - ((semitoneDist - 0.65) / 0.45) * 0.22;
  if (semitoneDist <= 1.8) return 0.58 - ((semitoneDist - 1.1) / 0.7) * 0.26;
  if (semitoneDist <= 3.0) return 0.32 - ((semitoneDist - 1.8) / 1.2) * 0.22;
  return Math.max(0, 0.1 * Math.exp(-(semitoneDist - 3.0) * 1.1));
}

/**
 * Extracts dominant reference vocal melody pitch (MIDI) using 3-harmonic spectral salience
 * in the human vocal fundamental band (110..980 Hz), rejecting flat percussion/noise.
 */
export function extractReferenceVocalPitchMidi(
  frequencies: Uint8Array,
  sampleRate = 48000
): number {
  const len = frequencies.length;
  if (!len) return 0;
  const nyquist = sampleRate / 2;
  const hzPerBin = nyquist / len;

  const minBin = Math.max(2, Math.floor(110 / hzPerBin));
  const maxBin = Math.min(len - 3, Math.floor(980 / hzPerBin));

  // Compute local band average to reject quiet noise / weak bleed
  let bandSum = 0;
  let bandCount = 0;
  for (let i = minBin; i <= maxBin; i++) {
    bandSum += frequencies[i];
    bandCount++;
  }
  const bandAvg = bandCount > 0 ? bandSum / bandCount : 0;
  if (bandAvg < 18) {
    return 0;
  }

  let bestBin = -1;
  let bestSalience = 0;

  for (let i = minBin; i <= maxBin; i++) {
    const f1 = frequencies[i];
    if (f1 < 68) continue;
    // Must be a local peak in the spectrum
    if (f1 < frequencies[i - 1] || f1 < frequencies[i + 1]) continue;

    const h2Bin = Math.min(len - 1, i * 2);
    const h3Bin = Math.min(len - 1, i * 3);
    const f2 = Math.max(
      frequencies[Math.max(0, h2Bin - 1)] || 0,
      frequencies[h2Bin] || 0,
      frequencies[Math.min(len - 1, h2Bin + 1)] || 0
    );
    const f3 = Math.max(
      frequencies[Math.max(0, h3Bin - 1)] || 0,
      frequencies[h3Bin] || 0,
      frequencies[Math.min(len - 1, h3Bin + 1)] || 0
    );

    const salience = f1 + 0.42 * f2 + 0.2 * f3;
    if (salience > bestSalience) {
      bestSalience = salience;
      bestBin = i;
    }
  }

  // Peak must clearly stand out above average band energy to be treated as melody
  if (bestBin < 0 || frequencies[bestBin] < Math.max(76, bandAvg * 1.65)) {
    return 0;
  }

  const alpha = frequencies[bestBin - 1] || 0;
  const beta = frequencies[bestBin] || 0;
  const gamma = frequencies[bestBin + 1] || 0;
  const denom = alpha - 2 * beta + gamma;
  const shift = Math.abs(denom) > 1e-4 ? (0.5 * (alpha - gamma)) / denom : 0;
  const freqHz = Math.max(85, (bestBin + shift) * hzPerBin);
  return hzToMidi(freqHz);
}

export function lineScoreToLabel(lineScore: number): KaraokeHitLabel {
  if (lineScore >= 860) return '完美';
  if (lineScore >= 720) return '优秀';
  if (lineScore >= 550) return '良好';
  return '加油';
}

export function scoreToGrade(score: number): KaraokeGrade {
  if (score >= 930) return 'SSS';
  if (score >= 850) return 'S';
  if (score >= 720) return 'A';
  if (score >= 580) return 'B';
  return 'C';
}

export function buildKaraokeSummary(params: {
  trackId: string;
  pitchScore: number;
  rhythmScore: number;
  breathScore: number;
  maxCombo: number;
  sangSeconds: number;
  demoMode: boolean;
  overrideTotalScore?: number;
}): KaraokeSummary {
  const pitch = Math.max(0, Math.min(100, Math.round(params.pitchScore)));
  const rhythm = Math.max(0, Math.min(100, Math.round(params.rhythmScore)));
  const breath = Math.max(0, Math.min(100, Math.round(params.breathScore)));

  const computedTotal = Math.round(pitch * 5.5 + rhythm * 2.5 + breath * 2.0);
  const totalScore = Math.max(
    0,
    Math.min(
      1000,
      params.overrideTotalScore !== undefined
        ? Math.round(params.overrideTotalScore)
        : computedTotal
    )
  );
  const grade = scoreToGrade(totalScore);

  const pitchComment =
    pitch >= 86
      ? '音高控制精准稳定，旋律走向把握得非常细腻。'
      : pitch >= 70
      ? '大部分乐句音准在线，副歌高音处可再放松喉部微调。'
      : '建议多听一遍原曲旋律线，先放慢跟唱熟悉主音走向。';

  const rhythmComment =
    rhythm >= 86
      ? '咬字与拍点契合极佳，起落干脆利落。'
      : rhythm >= 70
      ? '整体节奏感不错，个别换气后的起拍可以再提前半拍。'
      : '可紧盯中间歌词高亮切换节奏，跟着鼓点稳步进入每一句。';

  const breathComment =
    breath >= 86
      ? '音量饱满平稳，长音气息充沛有张力。'
      : breath >= 70
      ? '发声比较自然，遇到长乐句时注意提前深吸气。'
      : '可适当靠近麦克风并保持均匀吐气，让声音更连贯稳定。';

  const commentMap: Record<KaraokeGrade, string> = {
    SSS: '殿堂级发挥！情感与技巧俱佳，这首歌简直为你量身打造。',
    S: '惊艳演绎！音准节奏都保持在高水准，非常有舞台感染力。',
    A: '表现很棒！整体流畅动听，再多磨合几遍轻松冲击 S 级。',
    B: '渐入佳境！已经掌握了歌曲的基本韵律，继续加油。',
    C: '勇敢开唱就是好开始，熟悉旋律与换气后再来挑战一次吧。',
  };

  const { bestScore, isNewBest } = saveKaraokeBestForTrack(
    params.trackId,
    totalScore,
    grade
  );

  return {
    trackId: params.trackId,
    totalScore,
    grade,
    pitchScore: pitch,
    rhythmScore: rhythm,
    breathScore: breath,
    maxCombo: params.maxCombo,
    sangSeconds: Math.max(0, Math.round(params.sangSeconds)),
    comment: commentMap[grade],
    pitchComment,
    rhythmComment,
    breathComment,
    bestScore,
    isNewBest,
    demoMode: params.demoMode,
  };
}
