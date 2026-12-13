import type { StemSeparationQuality, StemSeparationRefineOptions } from '../types/music';

/**
 * MDX-Net STFT / iSTFT & WAV encoding utilities for Kim_Vocal_2.onnx.
 * Shared cleanly by both the browser (onnxruntime-web) and Node.js server (onnxruntime-node).
 */

export const MDX_MODEL_CONFIG = {
  id: 'Kim_Vocal_2',
  name: 'UVR MDX-Net Kim Vocal 2',
  filename: 'Kim_Vocal_2.onnx',
  sha256: 'ce74ef3b6a6024ce44211a07be9cf8bc6d87728cc852a68ab34eb8e58cde9c8b',
  sampleRate: 44100,
  nFft: 7680,
  hopLength: 1024,
  dimF: 3072,
  framesPerChunk: 256,
  compensate: 1.009,
  chunkSamples: 1024 * (256 - 1), // 261,120 samples (~5.921s)
  trimSamples: 7680 / 2, // 3,840 samples
} as const;

const N_FFT = MDX_MODEL_CONFIG.nFft; // 7680 = 15 * 512
const N1 = 15;
const N2 = 512;
const LOG2_N2 = 9;

// Precomputed tables initialized lazily once
let tablesReady = false;
let hannWindow: Float64Array;
let cachedWinSqAcc: Float64Array;
let bitRev512: Uint16Array;
let tw512Cos: Float64Array;
let tw512Sin: Float64Array;
let twCrossCos: Float64Array; // [n1 * N2 + n2] = cos(-2pi * n1 * n2 / 7680)
let twCrossSin: Float64Array;
let dft15Cos: Float64Array; // [k1 * 15 + n1]
let dft15Sin: Float64Array;

export interface MdxDspScratch {
  inRe: Float64Array;
  inIm: Float64Array;
  outRe: Float64Array;
  outIm: Float64Array;
  scratchRe: Float64Array;
  scratchIm: Float64Array;
  padded: Float32Array;
  overlapAcc: Float64Array;
}

export function createMdxScratchBuffers(): MdxDspScratch {
  const paddedLen = MDX_MODEL_CONFIG.chunkSamples + 2 * MDX_MODEL_CONFIG.trimSamples;
  return {
    inRe: new Float64Array(N_FFT),
    inIm: new Float64Array(N_FFT),
    outRe: new Float64Array(N_FFT),
    outIm: new Float64Array(N_FFT),
    scratchRe: new Float64Array(N_FFT),
    scratchIm: new Float64Array(N_FFT),
    padded: new Float32Array(paddedLen),
    overlapAcc: new Float64Array(paddedLen),
  };
}

function ensureTables(): void {
  if (tablesReady) return;

  // Periodic Hann window matching torch.hann_window(N_FFT, periodic=True)
  hannWindow = new Float64Array(N_FFT);
  for (let i = 0; i < N_FFT; i++) {
    hannWindow[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / N_FFT));
  }

  // Static squared-window normalization denominator (identical across every chunk)
  const { hopLength, framesPerChunk, chunkSamples, trimSamples } = MDX_MODEL_CONFIG;
  const paddedLen = chunkSamples + 2 * trimSamples;
  cachedWinSqAcc = new Float64Array(paddedLen);
  for (let t = 0; t < framesPerChunk; t++) {
    const start = t * hopLength;
    for (let n = 0; n < N_FFT; n++) {
      const w = hannWindow[n];
      cachedWinSqAcc[start + n] += w * w;
    }
  }
  for (let i = 0; i < paddedLen; i++) {
    if (cachedWinSqAcc[i] < 1e-8) cachedWinSqAcc[i] = 1e-8;
  }

  // Bit-reversal permutation for 512-point radix-2 FFT
  bitRev512 = new Uint16Array(N2);
  for (let i = 0; i < N2; i++) {
    let x = i;
    let r = 0;
    for (let b = 0; b < LOG2_N2; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    bitRev512[i] = r;
  }

  // Twiddle factors for radix-2 stages of 512-point FFT
  tw512Cos = new Float64Array(N2 / 2);
  tw512Sin = new Float64Array(N2 / 2);
  for (let i = 0; i < N2 / 2; i++) {
    const angle = (-2 * Math.PI * i) / N2;
    tw512Cos[i] = Math.cos(angle);
    tw512Sin[i] = Math.sin(angle);
  }

  // Cross-twiddle table for 15 x 512 Cooley-Tukey decomposition
  twCrossCos = new Float64Array(N1 * N2);
  twCrossSin = new Float64Array(N1 * N2);
  for (let k1 = 0; k1 < N1; k1++) {
    for (let n2 = 0; n2 < N2; n2++) {
      const angle = (-2 * Math.PI * k1 * n2) / N_FFT;
      const idx = k1 * N2 + n2;
      twCrossCos[idx] = Math.cos(angle);
      twCrossSin[idx] = Math.sin(angle);
    }
  }

  // 15-point DFT table
  dft15Cos = new Float64Array(N1 * N1);
  dft15Sin = new Float64Array(N1 * N1);
  for (let k = 0; k < N1; k++) {
    for (let n = 0; n < N1; n++) {
      const angle = (-2 * Math.PI * k * n) / N1;
      const idx = k * N1 + n;
      dft15Cos[idx] = Math.cos(angle);
      dft15Sin[idx] = Math.sin(angle);
    }
  }

  tablesReady = true;
}

/**
 * Exact 7680-point Complex FFT via 15 x 512 Cooley-Tukey decomposition.
 */
function fft7680(
  inRe: Float64Array,
  inIm: Float64Array,
  outRe: Float64Array,
  outIm: Float64Array,
  scratchRe: Float64Array,
  scratchIm: Float64Array
): void {
  ensureTables();

  // Step A: 15-point DFT over n1 for each n2 = 0..511
  for (let n2 = 0; n2 < N2; n2++) {
    for (let k1 = 0; k1 < N1; k1++) {
      let sumRe = 0;
      let sumIm = 0;
      const rowOffset = k1 * N1;
      for (let n1 = 0; n1 < N1; n1++) {
        const srcIdx = n1 * N2 + n2;
        const xr = inRe[srcIdx];
        const xi = inIm[srcIdx];
        const c = dft15Cos[rowOffset + n1];
        const s = dft15Sin[rowOffset + n1];
        sumRe += xr * c - xi * s;
        sumIm += xr * s + xi * c;
      }
      // Step B: Multiply by twiddle W_7680^(k1 * n2)
      const twIdx = k1 * N2 + n2;
      const tc = twCrossCos[twIdx];
      const ts = twCrossSin[twIdx];
      scratchRe[twIdx] = sumRe * tc - sumIm * ts;
      scratchIm[twIdx] = sumRe * ts + sumIm * tc;
    }
  }

  // Step C: 512-point Radix-2 FFT along n2 for each k1 = 0..14
  for (let k1 = 0; k1 < N1; k1++) {
    const base = k1 * N2;
    for (let i = 0; i < N2; i++) {
      const src = base + bitRev512[i];
      outRe[base + i] = scratchRe[src];
      outIm[base + i] = scratchIm[src];
    }

    for (let size = 2; size <= N2; size <<= 1) {
      const half = size >> 1;
      const step = N2 / size;
      for (let i = 0; i < N2; i += size) {
        for (let j = 0; j < half; j++) {
          const twIdx = j * step;
          const c = tw512Cos[twIdx];
          const s = tw512Sin[twIdx];
          const evenIdx = base + i + j;
          const oddIdx = evenIdx + half;
          const or = outRe[oddIdx];
          const oi = outIm[oddIdx];
          const tr = or * c - oi * s;
          const ti = or * s + oi * c;
          const er = outRe[evenIdx];
          const ei = outIm[evenIdx];
          outRe[evenIdx] = er + tr;
          outIm[evenIdx] = ei + ti;
          outRe[oddIdx] = er - tr;
          outIm[oddIdx] = ei - ti;
        }
      }
    }
  }

  // Transpose outRe/outIm from [k1 * 512 + k2] to flat [k1 + 15 * k2] via scratch
  scratchRe.set(outRe);
  scratchIm.set(outIm);
  for (let k1 = 0; k1 < N1; k1++) {
    const srcBase = k1 * N2;
    for (let k2 = 0; k2 < N2; k2++) {
      const dst = k1 + N1 * k2;
      outRe[dst] = scratchRe[srcBase + k2];
      outIm[dst] = scratchIm[srcBase + k2];
    }
  }
}

function ifft7680(
  inRe: Float64Array,
  inIm: Float64Array,
  outRe: Float64Array,
  outIm: Float64Array,
  scratchRe: Float64Array,
  scratchIm: Float64Array
): void {
  for (let i = 0; i < N_FFT; i++) {
    inIm[i] = -inIm[i];
  }
  fft7680(inRe, inIm, outRe, outIm, scratchRe, scratchIm);
  const invN = 1 / N_FFT;
  for (let i = 0; i < N_FFT; i++) {
    inIm[i] = -inIm[i];
    outRe[i] *= invN;
    outIm[i] = -outIm[i] * invN;
  }
}

function reflectIndex(idx: number, len: number): number {
  if (len <= 1) return 0;
  let i = idx;
  while (i < 0 || i >= len) {
    if (i < 0) i = -i;
    if (i >= len) i = 2 * len - 2 - i;
  }
  return i;
}

/**
 * Converts a 2-channel stereo waveform chunk of length `chunkSamples` (261,120)
 * into a flat Float32Array tensor of shape [1, 4, 3072, 256] matching Kim_Vocal_2.onnx.
 */
export function stftChunkToTensor(
  left: Float32Array,
  right: Float32Array,
  tensorOut: Float32Array,
  scratch?: MdxDspScratch
): void {
  ensureTables();
  const { hopLength, dimF, framesPerChunk, chunkSamples, trimSamples } = MDX_MODEL_CONFIG;
  const paddedLen = chunkSamples + 2 * trimSamples; // 268,800

  const buf = scratch || createMdxScratchBuffers();
  const { inRe, inIm, outRe, outIm, scratchRe, scratchIm, padded } = buf;
  const planeSize = dimF * framesPerChunk;

  const processChannel = (signal: Float32Array, realPlaneOffset: number, imagPlaneOffset: number) => {
    for (let i = 0; i < trimSamples; i++) {
      padded[i] = signal[reflectIndex(i - trimSamples, chunkSamples)];
    }
    padded.set(signal.subarray(0, chunkSamples), trimSamples);
    for (let i = chunkSamples + trimSamples; i < paddedLen; i++) {
      padded[i] = signal[reflectIndex(i - trimSamples, chunkSamples)];
    }

    for (let t = 0; t < framesPerChunk; t++) {
      const start = t * hopLength;
      for (let n = 0; n < N_FFT; n++) {
        inRe[n] = padded[start + n] * hannWindow[n];
        inIm[n] = 0;
      }
      fft7680(inRe, inIm, outRe, outIm, scratchRe, scratchIm);

      for (let f = 0; f < dimF; f++) {
        const idx = f * framesPerChunk + t;
        tensorOut[realPlaneOffset + idx] = outRe[f];
        tensorOut[imagPlaneOffset + idx] = outIm[f];
      }
    }
  };

  processChannel(left, 0, planeSize);
  processChannel(right, planeSize * 2, planeSize * 3);
}

/**
 * Converts a model output Float32Array tensor of shape [1, 4, 3072, 256]
 * back into 2-channel stereo waveform arrays of length `chunkSamples` (261,120).
 */
export function tensorToIstftChunk(
  tensor: Float32Array,
  outLeft: Float32Array,
  outRight: Float32Array,
  compensate = MDX_MODEL_CONFIG.compensate,
  scratch?: MdxDspScratch
): void {
  ensureTables();
  const { hopLength, dimF, framesPerChunk, chunkSamples, trimSamples } = MDX_MODEL_CONFIG;
  const planeSize = dimF * framesPerChunk;

  const buf = scratch || createMdxScratchBuffers();
  const {
    inRe: specRe,
    inIm: specIm,
    outRe: timeRe,
    outIm: timeIm,
    scratchRe,
    scratchIm,
    overlapAcc,
  } = buf;

  const reconstructChannel = (
    realPlaneOffset: number,
    imagPlaneOffset: number,
    dest: Float32Array
  ) => {
    overlapAcc.fill(0);

    for (let t = 0; t < framesPerChunk; t++) {
      specRe.fill(0);
      specIm.fill(0);

      for (let f = 0; f < dimF; f++) {
        const idx = f * framesPerChunk + t;
        const re = tensor[realPlaneOffset + idx];
        const im = tensor[imagPlaneOffset + idx];
        specRe[f] = re;
        specIm[f] = im;
        if (f > 0 && f < N_FFT / 2) {
          specRe[N_FFT - f] = re;
          specIm[N_FFT - f] = -im;
        }
      }

      ifft7680(specRe, specIm, timeRe, timeIm, scratchRe, scratchIm);

      const start = t * hopLength;
      for (let n = 0; n < N_FFT; n++) {
        overlapAcc[start + n] += timeRe[n] * hannWindow[n];
      }
    }

    for (let i = 0; i < chunkSamples; i++) {
      const pIdx = i + trimSamples;
      dest[i] = (overlapAcc[pIdx] / cachedWinSqAcc[pIdx]) * compensate;
    }
  };

  reconstructChannel(0, planeSize, outLeft);
  reconstructChannel(planeSize * 2, planeSize * 3, outRight);
}

/**
 * Overlap-add chunk presets:
 * - Standard (32,768 samples, ~0.74s) for balanced speed
 * - High-precision (65,536 samples, ~1.48s) for ultra-clean seam blending
 */
export const CHUNK_OVERLAP_SAMPLES = 32768;
export const CHUNK_OVERLAP_HIGH = 65536;

export interface ChunkPlanItem {
  index: number;
  start: number;
  end: number;
  validLen: number;
}

export function buildChunkPlan(
  totalSamples: number,
  overlapSamples: number = CHUNK_OVERLAP_SAMPLES
): ChunkPlanItem[] {
  const chunkLen = MDX_MODEL_CONFIG.chunkSamples;
  const safeOverlap = Math.max(
    MDX_MODEL_CONFIG.trimSamples * 2 + 1024,
    Math.min(chunkLen - 16384, Math.round(overlapSamples))
  );
  const stride = chunkLen - safeOverlap;
  const plan: ChunkPlanItem[] = [];
  if (totalSamples <= 0) return plan;

  let start = 0;
  let index = 0;
  while (start < totalSamples) {
    const end = Math.min(totalSamples, start + chunkLen);
    plan.push({
      index,
      start,
      end,
      validLen: end - start,
    });
    if (end >= totalSamples) break;
    start += stride;
    index++;
  }
  return plan;
}

/**
 * Accumulates a separated chunk into full-track vocal buffers with cosine-tapered overlap weighting.
 */
export function accumulateChunk(
  item: ChunkPlanItem,
  totalChunks: number,
  chunkL: Float32Array,
  chunkR: Float32Array,
  accL: Float32Array,
  accR: Float32Array,
  weightAcc: Float32Array,
  overlapSamples: number = CHUNK_OVERLAP_SAMPLES
): void {
  const margin = MDX_MODEL_CONFIG.trimSamples;
  const overlap = Math.max(
    margin * 2 + 1024,
    Math.min(MDX_MODEL_CONFIG.chunkSamples - 16384, Math.round(overlapSamples))
  );
  const len = item.validLen;

  for (let i = 0; i < len; i++) {
    let w = 1.0;

    if (item.index > 0) {
      if (i < margin) {
        w = 0.0;
      } else if (i < overlap) {
        const u = (i - margin) / Math.max(1, overlap - margin);
        w *= 0.5 * (1 - Math.cos(Math.PI * u));
      }
    }

    if (item.index < totalChunks - 1) {
      const distFromEnd = len - 1 - i;
      if (distFromEnd < margin) {
        w = 0.0;
      } else if (distFromEnd < overlap) {
        const u = (distFromEnd - margin) / Math.max(1, overlap - margin);
        w *= 0.5 * (1 - Math.cos(Math.PI * u));
      }
    }

    const pos = item.start + i;
    accL[pos] += chunkL[i] * w;
    accR[pos] += chunkR[i] * w;
    weightAcc[pos] += w;
  }
}

export function getPresetRefineDefaults(
  preset: StemSeparationQuality = 'balanced'
): Required<
  Pick<
    StemSeparationRefineOptions,
    | 'qualityPreset'
    | 'subBassCutoffHz'
    | 'bleedSuppression'
    | 'centerVocalFocus'
    | 'deEsserStrength'
    | 'reverbTailKeep'
    | 'overlapSamples'
  >
> {
  if (preset === 'ultra-clean') {
    return {
      qualityPreset: 'ultra-clean',
      subBassCutoffHz: 88,
      bleedSuppression: 0.52,
      centerVocalFocus: 0.28,
      deEsserStrength: 0.22,
      reverbTailKeep: 0.65,
      overlapSamples: CHUNK_OVERLAP_HIGH,
    };
  }
  if (preset === 'preserve-harmony') {
    return {
      qualityPreset: 'preserve-harmony',
      subBassCutoffHz: 62,
      bleedSuppression: 0.14,
      centerVocalFocus: 0.02,
      deEsserStrength: 0.06,
      reverbTailKeep: 0.94,
      overlapSamples: CHUNK_OVERLAP_HIGH,
    };
  }
  return {
    qualityPreset: 'balanced',
    subBassCutoffHz: 78,
    bleedSuppression: 0.28,
    centerVocalFocus: 0.12,
    deEsserStrength: 0.1,
    reverbTailKeep: 0.82,
    overlapSamples: CHUNK_OVERLAP_SAMPLES,
  };
}

function clampNum(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function softLimitSample(x: number): number {
  const absX = x < 0 ? -x : x;
  if (absX <= 0.985) return x;
  const excess = (absX - 0.985) / 0.05;
  const compressed = 0.985 + 0.0145 * Math.tanh(excess);
  return x < 0 ? -compressed : compressed;
}

/**
 * Zero-phase forward-backward 2nd-order Butterworth high-pass filter.
 * Removes sub-bass kick/bass bleed from isolated vocal track without phase shift,
 * allowing removed energy to return cleanly to the instrumental stem.
 */
function applyZeroPhaseHighPassInPlace(
  channel: Float32Array,
  cutoffHz: number,
  sampleRate: number
): void {
  const len = channel.length;
  if (len < 16 || cutoffHz <= 0) return;

  const w0 = (2 * Math.PI * clampNum(cutoffHz, 35, 180)) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / Math.SQRT2;
  const a0 = 1 + alpha;
  const b0 = (1 + cosW0) / 2 / a0;
  const b1 = -(1 + cosW0) / a0;
  const b2 = b0;
  const a1 = (-2 * cosW0) / a0;
  const a2 = (1 - alpha) / a0;

  // Forward pass
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < len; i++) {
    const x0 = channel[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    channel[i] = y0;
  }

  // Backward pass
  x1 = 0;
  x2 = 0;
  y1 = 0;
  y2 = 0;
  for (let i = len - 1; i >= 0; i--) {
    const x0 = channel[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    channel[i] = y0;
  }
}

/**
 * Finalizes separated Vocal with optional energy-conserving spectral/Mid-Side bleed cleanup
 * and derives Instrumental = Mix - Vocal with peak-preserving soft limiting.
 */
export function finalizeStems(
  mixL: Float32Array,
  mixR: Float32Array,
  vocalAccL: Float32Array,
  vocalAccR: Float32Array,
  weightAcc: Float32Array,
  refineOptions?: StemSeparationRefineOptions
): {
  vocalL: Float32Array;
  vocalR: Float32Array;
  instL: Float32Array;
  instR: Float32Array;
} {
  const len = mixL.length;
  const vocalL = new Float32Array(len);
  const vocalR = new Float32Array(len);
  const instL = new Float32Array(len);
  const instR = new Float32Array(len);

  const defaults = getPresetRefineDefaults(refineOptions?.qualityPreset || 'balanced');
  const subBassCutoffHz = clampNum(
    refineOptions?.subBassCutoffHz ?? defaults.subBassCutoffHz,
    0,
    160
  );
  const bleedSuppression = clampNum(
    refineOptions?.bleedSuppression ?? defaults.bleedSuppression,
    0,
    0.85
  );
  const centerVocalFocus = clampNum(
    refineOptions?.centerVocalFocus ?? defaults.centerVocalFocus,
    0,
    0.65
  );
  const deEsserStrength = clampNum(
    refineOptions?.deEsserStrength ?? defaults.deEsserStrength,
    0,
    0.7
  );
  const reverbTailKeep = clampNum(
    refineOptions?.reverbTailKeep ?? defaults.reverbTailKeep,
    0.1,
    1.0
  );

  // 1. Normalize accumulated vocal chunks + remove DC bias
  let dcSumL = 0;
  let dcSumR = 0;
  for (let i = 0; i < len; i++) {
    const w = weightAcc[i];
    if (w > 1e-6) {
      const vl = vocalAccL[i] / w;
      const vr = vocalAccR[i] / w;
      vocalL[i] = vl;
      vocalR[i] = vr;
      dcSumL += vl;
      dcSumR += vr;
    }
  }
  if (len > 0) {
    const meanL = dcSumL / len;
    const meanR = dcSumR / len;
    if (Math.abs(meanL) > 1e-5 || Math.abs(meanR) > 1e-5) {
      for (let i = 0; i < len; i++) {
        vocalL[i] -= meanL;
        vocalR[i] -= meanR;
      }
    }
  }

  // 2. Zero-phase sub-bass cleanup (restores kick/bass punch to instrumental stem)
  if (subBassCutoffHz >= 35) {
    applyZeroPhaseHighPassInPlace(vocalL, subBassCutoffHz, MDX_MODEL_CONFIG.sampleRate);
    applyZeroPhaseHighPassInPlace(vocalR, subBassCutoffHz, MDX_MODEL_CONFIG.sampleRate);
  }

  // 3. Smooth 10ms-hop RMS block-wise bleed suppression & Mid/Side focus (energy-conserving)
  if (len > 882 && (bleedSuppression > 0.01 || centerVocalFocus > 0.01 || deEsserStrength > 0.01)) {
    const hop = 441; // 10ms at 44.1kHz
    const win = 882; // 20ms window
    const numHops = Math.ceil(len / hop) + 1;
    const bleedGains = new Float32Array(numHops);
    const sideGains = new Float32Array(numHops);
    const airGains = new Float32Array(numHops);

    let smoothBleed = 1.0;
    let smoothSide = 1.0;
    let smoothAir = 1.0;
    const releaseAlpha = 0.1 + 0.28 * (1 - reverbTailKeep);

    for (let h = 0; h < numHops; h++) {
      const start = Math.min(len - 1, h * hop);
      const end = Math.min(len, start + win);
      const count = Math.max(1, end - start);

      let vSum = 0;
      let mSum = 0;
      let midSum = 0;
      let sideSum = 0;

      for (let i = start; i < end; i++) {
        const vl = vocalL[i];
        const vr = vocalR[i];
        const ml = mixL[i];
        const mr = mixR[i];
        vSum += 0.5 * (vl * vl + vr * vr);
        mSum += 0.5 * (ml * ml + mr * mr);
        const mid = 0.5 * (vl + vr);
        const side = 0.5 * (vl - vr);
        midSum += mid * mid;
        sideSum += side * side;
      }

      const vRms = Math.sqrt(vSum / count);
      const mRms = Math.sqrt(mSum / count);
      const midRms = Math.sqrt(midSum / count);
      const sideRms = Math.sqrt(sideSum / count);

      const vocalToMix = vRms / (mRms + 1e-6);
      const voicePresence = clampNum(
        clampNum((vRms - 0.0035) / 0.022, 0, 1) * 0.55 +
          clampNum((vocalToMix - 0.06) / 0.16, 0, 1) * 0.45,
        0,
        1
      );

      const targetBleed = 1 - bleedSuppression * (1 - voicePresence);
      const bleedAlpha = targetBleed > smoothBleed ? 0.65 : releaseAlpha;
      smoothBleed += (targetBleed - smoothBleed) * bleedAlpha;
      bleedGains[h] = smoothBleed;

      const sideRatio = sideRms / (midRms + 1e-6);
      const wideBleedIndicator = clampNum((sideRatio - 0.58) / 0.8, 0, 1);
      const targetSide =
        1 - centerVocalFocus * wideBleedIndicator * (0.35 + 0.65 * (1 - voicePresence));
      smoothSide += (targetSide - smoothSide) * 0.35;
      sideGains[h] = smoothSide;

      const targetAir = 1 - deEsserStrength * (1 - voicePresence);
      smoothAir += (targetAir - smoothAir) * 0.4;
      airGains[h] = smoothAir;
    }

    // 1-pole low-pass tracker (~7.5 kHz) for isolating high-frequency hi-hat/air bleed during non-singing passages
    const lpAlpha = 0.58;
    let lpL = 0;
    let lpR = 0;

    for (let i = 0; i < len; i++) {
      const hopF = i / hop;
      const h0 = Math.min(numHops - 1, hopF | 0);
      const h1 = Math.min(numHops - 1, h0 + 1);
      const frac = hopF - h0;

      const gBleed = bleedGains[h0] + (bleedGains[h1] - bleedGains[h0]) * frac;
      const gSide = sideGains[h0] + (sideGains[h1] - sideGains[h0]) * frac;
      const gAir = airGains[h0] + (airGains[h1] - airGains[h0]) * frac;

      let vl = vocalL[i];
      let vr = vocalR[i];

      if (gAir < 0.995) {
        lpL += lpAlpha * (vl - lpL);
        lpR += lpAlpha * (vr - lpR);
        vl = lpL + (vl - lpL) * gAir;
        vr = lpR + (vr - lpR) * gAir;
      }

      const mid = 0.5 * (vl + vr) * gBleed;
      const side = 0.5 * (vl - vr) * gBleed * gSide;
      vocalL[i] = mid + side;
      vocalR[i] = mid - side;
    }
  }

  // 4. Energy-conserving subtraction (Inst = Mix - Vocal) + peak-preserving soft limiter
  for (let i = 0; i < len; i++) {
    const vl = softLimitSample(vocalL[i]);
    const vr = softLimitSample(vocalR[i]);
    vocalL[i] = vl;
    vocalR[i] = vr;
    instL[i] = softLimitSample(mixL[i] - vl);
    instR[i] = softLimitSample(mixR[i] - vr);
  }

  return { vocalL, vocalR, instL, instR };
}

/**
 * Encodes stereo Float32Array PCM channels into a standard 16-bit PCM WAV Uint8Array.
 */
export function encodeStereoWav(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number = MDX_MODEL_CONFIG.sampleRate
): Uint8Array {
  const numFrames = left.length;
  const dataBytes = numFrames * 4; // 2 channels * 2 bytes (16-bit)
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 2, true); // stereo
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true); // byte rate
  view.setUint16(32, 4, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    view.setInt16(offset, l < 0 ? l * 0x8000 : l * 0x7fff, true);
    view.setInt16(offset + 2, r < 0 ? r * 0x8000 : r * 0x7fff, true);
    offset += 4;
  }

  return new Uint8Array(buf);
}

