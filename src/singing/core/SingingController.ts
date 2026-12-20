import { LyricLine } from '../../types/music';
import { MicCaptureStatus } from '../audio/AudioCapture';
import { FinalScoreSummary } from '../scoring/FinalScore';
import { SentenceScoreResult } from '../scoring/SentenceScorer';
import { SingingEngine, SingingLiveSnapshot } from './SingingEngine';

/**
 * Thin controller wrapper bridging SingingEngine's rAF loop to React components.
 */
export class SingingController {
  public readonly engine = new SingingEngine();
  private rafId: number | null = null;
  private lastStamp = 0;

  public prepare(
    trackId: string,
    lyrics: LyricLine[],
    duration: number,
    lyricsOffsetMs: number
  ): void {
    this.engine.prepareTrack(trackId, lyrics, duration, lyricsOffsetMs);
  }

  public async startMic(options?: {
    rawHeadphoneMode?: boolean;
    onInterrupt?: (reason: string) => void;
  }): Promise<{ ok: boolean; status: MicCaptureStatus; message?: string }> {
    return this.engine.startMicrophone(options);
  }

  public stopMic(): void {
    this.stopLoop();
    this.engine.stopMicrophone();
  }

  public reset(): void {
    this.engine.resetSession();
  }

  public setGateThreshold(value: number): void {
    this.engine.setGateThreshold(value);
  }

  public addPitchRangeBonus(bonusPct: number, waveColor: string): number {
    return this.engine.addPitchRangeBonus(bonusPct, waveColor);
  }

  public resetPitchRangeBonus(): number {
    return this.engine.resetPitchRangeBonus();
  }

  public startLoop(params: {
    getCanvas: () => HTMLCanvasElement | null;
    getPlaybackState: () => {
      currentTime: number;
      lyricsOffsetMs: number;
      isPlaying: boolean;
    };
    onSnapshot: (snapshot: SingingLiveSnapshot) => void;
  }): void {
    this.stopLoop();
    this.lastStamp = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.1, Math.max(0.001, (now - this.lastStamp) / 1000));
      this.lastStamp = now;
      const state = params.getPlaybackState();
      const snapshot = this.engine.step({
        nowMs: now,
        dt,
        currentTime: state.currentTime,
        lyricsOffsetMs: state.lyricsOffsetMs,
        isPlaying: state.isPlaying,
        canvas: params.getCanvas(),
      });
      if (snapshot) {
        params.onSnapshot(snapshot);
      }
      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  public stopLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  public finish(): { summary: FinalScoreSummary; sentences: SentenceScoreResult[] } {
    this.stopLoop();
    const summary = this.engine.finishSession();
    return { summary, sentences: this.engine.getSentenceResults() };
  }
}
