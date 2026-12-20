export interface SpectralSnapshot {
  lowEnergy: number; // 0..1 (80..250 Hz)
  vocalEnergy: number; // 0..1 (250..1800 Hz)
  presenceEnergy: number; // 0..1 (1800..4500 Hz)
  spectralFlatness: number; // 0..1 (0 = tonal singing, 1 = noisy hiss/breath)
}

/**
 * Lightweight FFT spectral analyzer for vocal tone characterization,
 * breath/noise rejection, and speaker bleed awareness.
 */
export class AudioAnalyzer {
  private freqBuf: Uint8Array<ArrayBuffer> | null = null;

  public analyzeSpectrum(analyser: AnalyserNode | null, sampleRate: number): SpectralSnapshot {
    if (!analyser || !sampleRate) {
      return { lowEnergy: 0, vocalEnergy: 0, presenceEnergy: 0, spectralFlatness: 1 };
    }

    if (!this.freqBuf || this.freqBuf.length !== analyser.frequencyBinCount) {
      this.freqBuf = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    }
    analyser.getByteFrequencyData(this.freqBuf);

    const len = this.freqBuf.length;
    const hzPerBin = (sampleRate / 2) / len;

    let lowSum = 0;
    let lowN = 0;
    let vocalSum = 0;
    let vocalN = 0;
    let presSum = 0;
    let presN = 0;
    let geoLogSum = 0;
    let arithSum = 0;
    let flatN = 0;

    for (let i = 1; i < len; i++) {
      const f = i * hzPerBin;
      const v = this.freqBuf[i] / 255;
      if (f >= 80 && f < 250) {
        lowSum += v;
        lowN++;
      } else if (f >= 250 && f < 1800) {
        vocalSum += v;
        vocalN++;
        const clamped = Math.max(1e-4, v);
        geoLogSum += Math.log(clamped);
        arithSum += clamped;
        flatN++;
      } else if (f >= 1800 && f <= 4500) {
        presSum += v;
        presN++;
      }
    }

    const arithMean = flatN > 0 ? arithSum / flatN : 0;
    const geoMean = flatN > 0 ? Math.exp(geoLogSum / flatN) : 0;
    const spectralFlatness = arithMean > 1e-4 ? Math.min(1, geoMean / arithMean) : 1;

    return {
      lowEnergy: lowN > 0 ? lowSum / lowN : 0,
      vocalEnergy: vocalN > 0 ? vocalSum / vocalN : 0,
      presenceEnergy: presN > 0 ? presSum / presN : 0,
      spectralFlatness,
    };
  }
}
