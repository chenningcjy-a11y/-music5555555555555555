import { audioEngine } from '../../audio/AudioEngine';
import { LyricLine } from '../../types/music';
import { AudioAnalyzer } from '../audio/AudioAnalyzer';
import { AudioCapture, MicCaptureStatus } from '../audio/AudioCapture';
import { NoiseFilter } from '../audio/NoiseFilter';
import {
  computeCentsDelta,
  extractReferenceVocalPitchMidi,
} from '../audio/PitchDetector';
import { LyricSynchronizer } from '../lyrics/LyricSynchronizer';
import { NoteTimeline } from '../lyrics/NoteTimeline';
import { segmentSentences, SingingSentence } from '../lyrics/SentenceSegmenter';
import { buildFinalScoreSummary, FinalScoreSummary } from '../scoring/FinalScore';
import { centsToAccuracy } from '../scoring/PitchScorer';
import {
  createSentenceAccumulator,
  SentenceAccumulator,
  SentenceScoreResult,
  settleSentence,
  SingingHitLabel,
} from '../scoring/SentenceScorer';
import { PitchChart, PitchSamplePoint } from '../visualization/PitchChart';
import { AudioResourceManager } from './AudioResourceManager';

export interface SingingLiveSnapshot {
  micLevel: number;
  isVoiceActive: boolean;
  combo: number;
  liveLabel: SingingHitLabel;
  lastSentence: SentenceScoreResult | null;
  sentenceResults: SentenceScoreResult[];
  micError: string | null;
  processingMode: 'worklet' | 'analyser-fallback';
  referenceSource: 'imported-json' | 'live-harmonic-extraction' | 'missing';
}

/**
 * Core real-time singing recognition & scoring engine.
 * Decouples DSP, timeline alignment, per-sentence settlement, and canvas rendering
 * completely from React state updates.
 */
export class SingingEngine {
  private readonly capture = new AudioCapture();
  private readonly resources = new AudioResourceManager(this.capture);
  private readonly noiseFilter = new NoiseFilter();
  private readonly analyzer = new AudioAnalyzer();
  private readonly noteTimeline = new NoteTimeline();
  private readonly lyricSync = new LyricSynchronizer();
  private readonly pitchChart = new PitchChart();

  private trackId = '';
  private lyrics: LyricLine[] = [];
  private sentences: SingingSentence[] = [];
  // Automatically use maximum vocal pickup sensitivity (lowest noise gate threshold)
  private gateThreshold = 0.008;
  // Infinitely stackable standard pitch tolerance range bonus (%) from skill cards
  private pitchRangeBonusPct = 0;

  private samples: PitchSamplePoint[] = [];
  private sentenceResults: SentenceScoreResult[] = [];
  private currentAcc: SentenceAccumulator | null = null;
  private lastSentence: SentenceScoreResult | null = null;

  private combo = 0;
  private maxCombo = 0;
  private sangSeconds = 0;
  private lastUiPush = 0;
  private micError: string | null = null;
  private lastHitLabel: SingingHitLabel = '';

  public get micStatus(): MicCaptureStatus {
    return this.capture.isActive ? 'ready' : 'idle';
  }

  public get currentPitchRangeBonusPct(): number {
    return this.pitchRangeBonusPct;
  }

  public setGateThreshold(value: number): void {
    this.gateThreshold = Math.max(0.008, Math.min(0.055, value));
  }

  public addPitchRangeBonus(bonusPct: number, waveColor: string): number {
    if (bonusPct > 0) {
      this.pitchRangeBonusPct += bonusPct;
      this.pitchChart.triggerSkillWave(waveColor);
    }
    return this.pitchRangeBonusPct;
  }

  public resetPitchRangeBonus(): number {
    this.pitchRangeBonusPct = 0;
    this.pitchChart.triggerSkillWave('rgba(248,113,113,0.9)');
    return 0;
  }

  public prepareTrack(
    trackId: string,
    lyrics: LyricLine[],
    duration: number,
    lyricsOffsetMs: number
  ): void {
    this.trackId = trackId;
    this.lyrics = lyrics;
    this.noteTimeline.loadForTrack(trackId);
    this.sentences = segmentSentences(lyrics, duration, lyricsOffsetMs, this.noteTimeline);
  }

  public resetSession(): void {
    this.noiseFilter.reset();
    this.lyricSync.reset();
    this.pitchChart.reset();
    this.pitchRangeBonusPct = 0;
    this.samples = [];
    this.sentenceResults = [];
    this.currentAcc = null;
    this.lastSentence = null;
    this.combo = 0;
    this.maxCombo = 0;
    this.sangSeconds = 0;
    this.lastUiPush = 0;
    this.micError = null;
    this.lastHitLabel = '';
  }

  public async startMicrophone(options?: {
    rawHeadphoneMode?: boolean;
    onInterrupt?: (reason: string) => void;
  }): Promise<{ ok: boolean; status: MicCaptureStatus; message?: string }> {
    const res = await this.capture.start({
      rawHeadphoneMode: options?.rawHeadphoneMode,
      onInterrupt: (reason) => {
        this.micError = reason;
        options?.onInterrupt?.(reason);
      },
    });
    if (res.ok) {
      this.micError = null;
      this.resources.attachVisibilityGuard();
    } else {
      this.micError = res.message || '无法启动麦克风';
    }
    return res;
  }

  public stopMicrophone(): void {
    this.resources.releaseAll();
  }

  private settleCurrentSentence(): SentenceScoreResult | null {
    if (!this.currentAcc) return null;
    const result = settleSentence(this.currentAcc);
    console.info('[SingingDiagnostic]', result.diagnostic);
    this.sentenceResults = [...this.sentenceResults, result];
    this.lastSentence = result;
    this.currentAcc = null;
    return result;
  }

  /**
   * Called once per animation frame during singing.
   * Performs DSP read, pitch comparison, sentence boundary settlement, canvas render,
   * and returns a throttled snapshot (~11 Hz) for React UI.
   */
  public step(params: {
    nowMs: number;
    dt: number;
    currentTime: number;
    lyricsOffsetMs: number;
    isPlaying: boolean;
    canvas: HTMLCanvasElement | null;
  }): SingingLiveSnapshot | null {
    const { nowMs, dt, currentTime, lyricsOffsetMs, isPlaying, canvas } = params;
    const playbackTime = audioEngine.element.currentTime || currentTime;

    // 1. Sync lyric sentences and settle immediately when previous line ends
    if (isPlaying && this.sentences.length > 0) {
      const sync = this.lyricSync.update(this.lyrics, playbackTime, lyricsOffsetMs);
      if (sync.sentenceChanged) {
        if (sync.previousIndex >= 0 && this.currentAcc) {
          this.settleCurrentSentence();
        }
        const nextSentence = this.sentences[sync.activeIndex];
        if (nextSentence) {
          this.currentAcc = createSentenceAccumulator(
            nextSentence.lineIndex,
            nextSentence.text,
            nextSentence.startTime,
            nextSentence.endTime
          );
        } else {
          this.currentAcc = null;
        }
      }
    }

    // 2. Reference pitch (prefers imported standard JSON notes, falls back to harmonic extraction)
    const frame = audioEngine.getAnalysisFrame();
    const rawRefMidi = this.noteTimeline.hasImportedReference
      ? this.noteTimeline.getStandardMidiAtTime(playbackTime)
      : extractReferenceVocalPitchMidi(
          frame.frequencies,
          audioEngine.sampleRate || 44100
        );
    const refMidi = this.noiseFilter.filterReferencePitch(rawRefMidi);

    // 3. Mic pitch read (AudioWorklet-first, graceful YIN fallback)
    let userMidi = 0;
    let userRms = 0;
    let userClarity = 0;
    let voiceActive = false;

    if (this.capture.isActive && isPlaying) {
      const adaptiveThreshold = this.noiseFilter.getAdaptiveThreshold(this.gateThreshold);
      const { pitch } = this.capture.samplePitch(adaptiveThreshold, 0.22);
      userRms = pitch.rms;
      userClarity = pitch.clarity;
      this.noiseFilter.updateNoiseFloor(userRms, adaptiveThreshold);

      if (pitch.midi > 0) {
        userMidi = this.noiseFilter.filterUserPitch(pitch.midi);
        voiceActive = userMidi > 0;
      } else {
        this.noiseFilter.filterUserPitch(0);
        if (pitch.hasEnergy) {
          const spec = this.analyzer.analyzeSpectrum(
            this.capture.analyserNode,
            this.capture.sampleRate
          );
          // Reject pure high-frequency hiss/breath bursts
          voiceActive = spec.spectralFlatness < 0.72;
        }
      }
    }

    // 4. Accumulate continuous scoring metrics for the active sentence
    let hitQuality = 0;
    const acc = this.currentAcc;

    if (isPlaying && this.capture.isActive) {
      if (acc) acc.totalFrames += 1;

      if (voiceActive) {
        this.sangSeconds += dt;
        if (acc) {
          acc.voiceFrames += 1;
          if (acc.firstVoiceTime === null) acc.firstVoiceTime = playbackTime;
          if (userClarity > 0) {
            acc.claritySum += userClarity;
            acc.clarityFrames += 1;
          }
        }
      } else if (acc) {
        acc.invalidFrames += 1;
      }

      if (refMidi > 0) {
        if (acc) {
          acc.refFrames += 1;
          acc.refMidiSum += refMidi;
          acc.refMidiCount += 1;
          if (acc.firstRefTime === null) acc.firstRefTime = playbackTime;
        }
        if (voiceActive && acc) {
          acc.refHitFrames += 1;
        }
      } else if (voiceActive && acc && frame.volume < 0.04) {
        // Only penalize vocalizing during genuinely silent backing-track gaps
        acc.silentGapVoiceFrames += 1;
      }

      if (voiceActive && acc) {
        const envStability = Math.max(0, 1 - Math.abs(userRms - acc.lastRms) * 5.2);
        acc.envelopeSum += envStability;
        acc.envelopeFrames += 1;
        acc.lastRms = userRms;

        if (userMidi > 0) {
          acc.userMidiSum += userMidi;
          acc.userMidiCount += 1;
          if (acc.lastUserMidi > 0) {
            const userDelta = userMidi - acc.lastUserMidi;
            const absJump = Math.abs(userDelta);
            // Small smooth oscillations count as natural vibrato rather than error
            if (absJump >= 0.12 && absJump <= 0.65) {
              acc.vibratoFrames += 1;
            }
            const frameSteadiness =
              absJump <= 0.65 ? 1.0 : absJump <= 1.5 ? 0.78 : absJump <= 3.0 ? 0.45 : 0.15;
            acc.steadinessSum += frameSteadiness;
            acc.steadinessFrames += 1;

            if (refMidi > 0 && acc.lastRefMidi > 0) {
              const refDelta = refMidi - acc.lastRefMidi;
              let contour = 0.5;
              if (Math.abs(refDelta) < 0.35 && absJump < 0.65) {
                contour = 1.0;
              } else if (refDelta * userDelta > 0) {
                contour = Math.max(
                  0.4,
                  1.0 - Math.min(1, Math.abs(refDelta - userDelta) / 4.5) * 0.55
                );
              } else if (Math.abs(refDelta) > 0.7 && absJump > 0.7) {
                contour = 0.08;
              } else {
                contour = 0.32;
              }
              acc.contourSum += contour;
              acc.contourFrames += 1;
            }
          }
          acc.lastUserMidi = userMidi;
        } else {
          acc.lastUserMidi = 0;
        }

        acc.lastRefMidi = refMidi > 0 ? refMidi : 0;

        if (userMidi > 0 && refMidi > 0) {
          const absCents = Math.abs(computeCentsDelta(userMidi, refMidi));
          // Apply infinitely stackable skill-card pitch tolerance range expansion
          const toleranceScale = 1 + this.pitchRangeBonusPct / 100;
          hitQuality = centsToAccuracy(absCents / toleranceScale);
          // Duration-weighted pitch accuracy + true cents deviation tracking
          acc.pitchAccuracySum += hitQuality * dt;
          acc.pitchDurationWeight += dt;
          acc.pitchErrorCentsSum += absCents;
          acc.pitchErrorCentsCount += 1;

          if (hitQuality >= 0.76) {
            this.combo += 1;
            if (this.combo > this.maxCombo) this.maxCombo = this.combo;
          } else if (hitQuality < 0.32) {
            this.combo = 0;
          }
        }
      }
    }

    // 5. Append point to scrolling real-time pitch buffer
    const isPerfect = userMidi > 0 && refMidi > 0 && hitQuality >= 0.78;
    if (isPlaying) {
      this.samples.push({ t: playbackTime, refMidi, userMidi, hitQuality, isPerfect });
      const cutoff = playbackTime - 7.5;
      while (this.samples.length > 0 && this.samples[0].t < cutoff) {
        this.samples.shift();
      }
    }

    // 6. Render smooth 60fps canvas without triggering React re-renders
    if (canvas) {
      this.pitchChart.render(
        canvas,
        this.samples,
        playbackTime,
        refMidi,
        userMidi,
        isPlaying,
        dt
      );
    }

    // 7. Throttled snapshot emit (~11 Hz) for crisp, low-overhead React UI
    if (nowMs - this.lastUiPush >= 90) {
      this.lastUiPush = nowMs;
      if (voiceActive && userMidi > 0) {
        if (hitQuality >= 0.88) this.lastHitLabel = '完美';
        else if (hitQuality >= 0.72) this.lastHitLabel = '优秀';
        else if (hitQuality >= 0.52) this.lastHitLabel = '良好';
        else this.lastHitLabel = '加油';
      } else {
        this.lastHitLabel = '';
      }

      return {
        micLevel: Math.min(1, userRms * 12),
        isVoiceActive: voiceActive,
        combo: this.combo,
        liveLabel: this.lastHitLabel,
        lastSentence: this.lastSentence,
        sentenceResults: this.sentenceResults,
        micError: this.micError,
        processingMode: this.capture.processingMode,
        referenceSource: this.noteTimeline.source,
      };
    }

    return null;
  }

  public finishSession(): FinalScoreSummary {
    if (this.currentAcc) {
      this.settleCurrentSentence();
    }
    this.stopMicrophone();
    return buildFinalScoreSummary({
      trackId: this.trackId,
      sentences: this.sentenceResults,
      maxCombo: this.maxCombo,
      sangSeconds: this.sangSeconds,
    });
  }

  public getSentenceResults(): SentenceScoreResult[] {
    return this.sentenceResults;
  }
}
