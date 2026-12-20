/**
 * Inline AudioWorkletProcessor code executed on the dedicated audio rendering thread.
 * Maintains a fixed 2048-sample ring buffer and posts low-latency RMS + YIN pitch frames
 * without allocating arrays on every audio quantum or blocking the main UI thread.
 */
const WORKLET_PROCESSOR_SOURCE = `
class SingingYinProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.bufferSize = 2048;
    this.hopSize = 512;
    this.ring = new Float32Array(this.bufferSize);
    this.writeIndex = 0;
    this.samplesSinceEmit = 0;
    this.minFreq = 75;
    this.maxFreq = 1100;
    this.rmsThreshold = 0.014;
    this.yinThreshold = 0.22;
    this.cmndf = new Float32Array(Math.ceil(sampleRate / this.minFreq) + 4);

    this.port.onmessage = (event) => {
      const data = event.data;
      if (!data) return;
      if (typeof data.rmsThreshold === 'number') this.rmsThreshold = data.rmsThreshold;
      if (typeof data.yinThreshold === 'number') this.yinThreshold = data.yinThreshold;
    };
  }

  estimatePitch() {
    const n = this.bufferSize;
    const ring = this.ring;
    const w = this.writeIndex;

    let mean = 0;
    for (let i = 0; i < n; i++) {
      mean += ring[(w + i) % n];
    }
    mean /= n;

    let sumSq = 0;
    for (let i = 0; i < n; i++) {
      const v = ring[(w + i) % n] - mean;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / n);
    if (rms < this.rmsThreshold) {
      return { freqHz: 0, rms, clarity: 0, hasEnergy: false };
    }

    const minTau = Math.max(2, Math.floor(sampleRate / this.maxFreq));
    const maxTau = Math.min(Math.floor(n / 2) - 2, Math.floor(sampleRate / this.minFreq));
    const windowSize = Math.min(1024, n - maxTau - 1);
    const cmndf = this.cmndf;
    cmndf[0] = 1;
    let runningSum = 0;

    for (let tau = 1; tau <= maxTau; tau++) {
      let diffSum = 0;
      for (let i = 0; i < windowSize; i += 2) {
        const a = ring[(w + i) % n] - mean;
        const b = ring[(w + i + tau) % n] - mean;
        const d = a - b;
        diffSum += d * d;
      }
      runningSum += diffSum;
      cmndf[tau] = runningSum > 1e-8 ? (diffSum * tau) / runningSum : 1;
    }

    let bestTau = -1;
    for (let tau = minTau; tau < maxTau; tau++) {
      if (cmndf[tau] < this.yinThreshold) {
        while (tau + 1 < maxTau && cmndf[tau + 1] < cmndf[tau]) tau++;
        bestTau = tau;
        break;
      }
    }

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
        hasEnergy: rms >= this.rmsThreshold * 1.15,
      };
    }

    const s0 = cmndf[Math.max(minTau, bestTau - 1)];
    const s1 = cmndf[bestTau];
    const s2 = cmndf[Math.min(maxTau, bestTau + 1)];
    const denom = s0 - 2 * s1 + s2;
    const shift = Math.abs(denom) > 1e-6 ? (0.5 * (s0 - s2)) / denom : 0;
    const refinedTau = Math.max(minTau, bestTau + Math.max(-0.5, Math.min(0.5, shift)));
    const freqHz = sampleRate / refinedTau;
    const clarity = Math.max(0, Math.min(1, 1 - s1));

    if (!Number.isFinite(freqHz) || freqHz < this.minFreq || freqHz > this.maxFreq) {
      return { freqHz: 0, rms, clarity: 0, hasEnergy: rms >= this.rmsThreshold * 1.15 };
    }

    return { freqHz, rms, clarity, hasEnergy: true };
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const channel = input[0];
    const len = channel.length;
    const n = this.bufferSize;

    for (let i = 0; i < len; i++) {
      this.ring[this.writeIndex] = channel[i];
      this.writeIndex = (this.writeIndex + 1) % n;
    }

    this.samplesSinceEmit += len;
    if (this.samplesSinceEmit >= this.hopSize) {
      this.samplesSinceEmit = 0;
      const res = this.estimatePitch();
      this.port.postMessage(res);
    }

    return true;
  }
}

registerProcessor('singing-yin-processor', SingingYinProcessor);
`;

export function createSingingWorkletBlobUrl(): string {
  const blob = new Blob([WORKLET_PROCESSOR_SOURCE], { type: 'application/javascript' });
  return URL.createObjectURL(blob);
}
