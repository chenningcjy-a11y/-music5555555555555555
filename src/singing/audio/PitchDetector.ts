export interface PitchDetectionResult {
  freqHz: number;
  midi: number;
  noteName: string;
  rms: number;
  clarity: number; // 0..1 (1 = pure periodic singing tone)
  hasEnergy: boolean;
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function hzToMidi(hz: number): number {
  if (!Number.isFinite(hz) || hz <= 20) return 0;
  return 69 + 12 * Math.log2(hz / 440);
}

export function midiToNoteName(midi: number): string {
  if (!Number.isFinite(midi) || midi <= 0) return '—';
  const rounded = Math.round(midi);
  const name = NOTE_NAMES[((rounded % 12) + 12) % 12];
  const octave = Math.floor(rounded / 12) - 1;
  return `${name}${octave}`;
}

/**
 * Signed cents deviation between user MIDI and reference MIDI.
 * Positive = sharp (唱高), Negative = flat (唱低).
 * Octave-folded to [-600, +600] so singing a comfortable octave still tracks accurately.
 */
export function computeCentsDelta(userMidi: number, refMidi: number): number {
  if (userMidi <= 0 || refMidi <= 0) return 0;
  let diff = userMidi - refMidi;
  while (diff > 6) diff -= 12;
  while (diff < -6) diff += 12;
  return diff * 100;
}

/**
 * Absolute octave-folded semitone distance (0..6).
 */
export function foldedSemitoneDistance(midiA: number, midiB: number): number {
  if (midiA <= 0 || midiB <= 0) return 6;
  const diff = Math.abs(midiA - midiB) % 12;
  return diff > 6 ? 12 - diff : diff;
}

/**
 * Visually fold user pitch into the nearest octave of the reference pitch
 * so male/female octave singers see their trail smoothly over the target bar.
 */
export function alignOctaveToRef(userMidi: number, refMidi: number): number {
  if (userMidi <= 0 || refMidi <= 0) return userMidi;
  let best = userMidi;
  let bestDiff = Math.abs(userMidi - refMidi);
  for (const shift of [-24, -12, 12, 24]) {
    const cand = userMidi + shift;
    const d = Math.abs(cand - refMidi);
    if (d < bestDiff) {
      bestDiff = d;
      best = cand;
    }
  }
  return best;
}

/**
 * YIN fundamental frequency estimator (de Cheveigné & Kawahara, 2002).
 * Removes DC offset, computes CMNDF, and selects the FIRST local minimum below threshold
 * to eliminate octave-down lockups and flat stuck-channel pitch bugs.
 */
export function detectPitchYin(
  buffer: Float32Array,
  sampleRate: number,
  options?: { rmsThreshold?: number; yinThreshold?: number; minFreq?: number; maxFreq?: number }
): PitchDetectionResult {
  const rmsThreshold = options?.rmsThreshold ?? 0.015;
  const yinThreshold = options?.yinThreshold ?? 0.22;
  const minFreq = options?.minFreq ?? 75;
  const maxFreq = options?.maxFreq ?? 1100;
  const n = buffer.length;

  if (n < 512 || !sampleRate) {
    return { freqHz: 0, midi: 0, noteName: '—', rms: 0, clarity: 0, hasEnergy: false };
  }

  // 1. Remove DC offset so mic bias never traps pitch on a constant low frequency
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
    return { freqHz: 0, midi: 0, noteName: '—', rms, clarity: 0, hasEnergy: false };
  }

  const minTau = Math.max(2, Math.floor(sampleRate / maxFreq));
  const maxTau = Math.min(Math.floor(n / 2) - 2, Math.floor(sampleRate / minFreq));
  const windowSize = Math.min(1024, n - maxTau - 1);

  if (windowSize < 128 || maxTau <= minTau + 4) {
    return {
      freqHz: 0,
      midi: 0,
      noteName: '—',
      rms,
      clarity: 0,
      hasEnergy: rms >= rmsThreshold * 1.15,
    };
  }

  // 2. Cumulative Mean Normalized Difference Function (CMNDF)
  const cmndf = new Float32Array(maxTau + 1);
  cmndf[0] = 1;
  let runningSum = 0;

  for (let tau = 1; tau <= maxTau; tau++) {
    let diffSum = 0;
    for (let i = 0; i < windowSize; i += 2) {
      const a = buffer[i] - mean;
      const b = buffer[i + tau] - mean;
      const d = a - b;
      diffSum += d * d;
    }
    runningSum += diffSum;
    cmndf[tau] = runningSum > 1e-8 ? (diffSum * tau) / runningSum : 1;
  }

  // 3. First-minimum absolute threshold search
  let bestTau = -1;
  for (let tau = minTau; tau < maxTau; tau++) {
    if (cmndf[tau] < yinThreshold) {
      while (tau + 1 < maxTau && cmndf[tau + 1] < cmndf[tau]) {
        tau++;
      }
      bestTau = tau;
      break;
    }
  }

  // Fallback global minimum for softer/breathy singing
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
      midi: 0,
      noteName: '—',
      rms,
      clarity: Math.max(0, 1 - globalMinVal),
      hasEnergy: rms >= rmsThreshold * 1.15,
    };
  }

  // 4. Parabolic interpolation for sub-cent accuracy
  const s0 = cmndf[Math.max(minTau, bestTau - 1)];
  const s1 = cmndf[bestTau];
  const s2 = cmndf[Math.min(maxTau, bestTau + 1)];
  const denom = s0 - 2 * s1 + s2;
  const shift = Math.abs(denom) > 1e-6 ? (0.5 * (s0 - s2)) / denom : 0;
  const refinedTau = Math.max(minTau, bestTau + Math.max(-0.5, Math.min(0.5, shift)));

  const freqHz = sampleRate / refinedTau;
  const clarity = Math.max(0, Math.min(1, 1 - s1));

  if (!Number.isFinite(freqHz) || freqHz < minFreq || freqHz > maxFreq) {
    return {
      freqHz: 0,
      midi: 0,
      noteName: '—',
      rms,
      clarity: 0,
      hasEnergy: rms >= rmsThreshold * 1.15,
    };
  }

  const midi = hzToMidi(freqHz);
  return {
    freqHz,
    midi,
    noteName: midiToNoteName(midi),
    rms,
    clarity,
    hasEnergy: true,
  };
}

/**
 * Extracts dominant reference vocal melody pitch (MIDI) using 3-harmonic spectral salience
 * in the human vocal fundamental band (110..980 Hz), rejecting flat percussion and noise.
 */
export function extractReferenceVocalPitchMidi(
  frequencies: Uint8Array,
  sampleRate: number
): number {
  const len = frequencies.length;
  if (!len || !sampleRate) return 0;
  const nyquist = sampleRate / 2;
  const hzPerBin = nyquist / len;

  const minBin = Math.max(2, Math.floor(110 / hzPerBin));
  const maxBin = Math.min(len - 3, Math.floor(980 / hzPerBin));

  let bandSum = 0;
  let bandCount = 0;
  for (let i = minBin; i <= maxBin; i++) {
    bandSum += frequencies[i];
    bandCount++;
  }
  const bandAvg = bandCount > 0 ? bandSum / bandCount : 0;
  if (bandAvg < 10) return 0;

  let bestBin = -1;
  let bestSalience = 0;

  for (let i = minBin; i <= maxBin; i++) {
    const f1 = frequencies[i];
    if (f1 < 48) continue;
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

  if (bestBin < 0 || frequencies[bestBin] < Math.max(48, bandAvg * 1.28)) {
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
