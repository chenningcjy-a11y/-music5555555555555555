/**
 * Adaptive noise floor tracker, 3-sample median spike filter,
 * and exponential smoother for clean, responsive real-time vocal tracking.
 */
export class NoiseFilter {
  private noiseFloor = 0.008;
  private medianBuf: number[] = [];
  private smoothedMidi = 0;
  private smoothedRefMidi = 0;

  public reset(): void {
    this.noiseFloor = 0.008;
    this.medianBuf = [];
    this.smoothedMidi = 0;
    this.smoothedRefMidi = 0;
  }

  public getAdaptiveThreshold(userGate: number): number {
    return Math.max(userGate, this.noiseFloor * 2.1);
  }

  public updateNoiseFloor(rms: number, adaptiveThreshold: number): void {
    if (rms < adaptiveThreshold * 0.85) {
      this.noiseFloor = Math.min(0.025, this.noiseFloor * 0.985 + rms * 0.015);
    }
  }

  /**
   * Filters single-frame octave glitches with a 3-sample median while preserving natural vibrato.
   */
  public filterUserPitch(rawMidi: number): number {
    if (rawMidi <= 0) {
      this.medianBuf = [];
      this.smoothedMidi = 0;
      return 0;
    }

    this.medianBuf.push(rawMidi);
    if (this.medianBuf.length > 3) {
      this.medianBuf.shift();
    }

    const sorted = [...this.medianBuf].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];

    if (this.smoothedMidi <= 0 || Math.abs(median - this.smoothedMidi) > 6) {
      this.smoothedMidi = median;
    } else {
      // Gentle smoothing preserves real pitch movement and vibrato
      this.smoothedMidi = this.smoothedMidi * 0.35 + median * 0.65;
    }

    return this.smoothedMidi;
  }

  /**
   * Light EMA smoother for the song's reference vocal melody bar.
   */
  public filterReferencePitch(rawRefMidi: number): number {
    if (rawRefMidi <= 0) {
      this.smoothedRefMidi = 0;
      return 0;
    }

    if (this.smoothedRefMidi <= 0 || Math.abs(rawRefMidi - this.smoothedRefMidi) > 7) {
      this.smoothedRefMidi = rawRefMidi;
    } else {
      this.smoothedRefMidi = this.smoothedRefMidi * 0.62 + rawRefMidi * 0.38;
    }

    return this.smoothedRefMidi;
  }
}
