import { AudioAnalysisFrame, AudioDspSettings, MusicLabSettings } from '../types/music';
import {
  DEFAULT_AUDIO_SETTINGS,
  DEFAULT_MUSIC_LAB_SETTINGS,
  EQ_BANDS,
} from '../utils/constants';
import { buildTubeSaturationCurve, normalizeMusicLabSettings } from './musicLabMath';

const LAB_QUANTIZER_WORKLET_CODE = `
class LuminaLabQuantizerProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'holdSamples', defaultValue: 1, minValue: 1, maxValue: 64, automationRate: 'k-rate' },
      { name: 'bitDepth', defaultValue: 24, minValue: 4, maxValue: 24, automationRate: 'k-rate' },
      { name: 'ditherAmount', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' }
    ];
  }
  constructor() {
    super();
    this.phase = [0, 0];
    this.held = [0, 0];
  }
  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !output) return true;
    const hold = Math.max(1, parameters.holdSamples[0] || 1);
    const bits = Math.max(4, Math.min(24, Math.round(parameters.bitDepth[0] || 24)));
    const dither = Math.max(0, Math.min(1, parameters.ditherAmount[0] || 0));
    const quantizeOn = bits < 24;
    const levels = Math.pow(2, bits - 1);
    const stepSize = 1 / levels;
    const channels = Math.min(input.length, output.length);
    for (let ch = 0; ch < channels; ch++) {
      const inBuf = input[ch];
      const outBuf = output[ch];
      let p = this.phase[ch] || 0;
      let h = this.held[ch] || 0;
      for (let i = 0; i < inBuf.length; i++) {
        p += 1;
        if (p >= hold) {
          p -= hold;
          let sample = inBuf[i];
          if (quantizeOn) {
            const tpdf = dither > 0 ? ((Math.random() - Math.random()) * stepSize * dither) : 0;
            sample = Math.round((sample + tpdf) * levels) / levels;
            if (sample > 1) sample = 1;
            else if (sample < -1) sample = -1;
          }
          h = sample;
        }
        outBuf[i] = h;
      }
      this.phase[ch] = p;
      this.held[ch] = h;
    }
    return true;
  }
}
registerProcessor('lumina-lab-quantizer', LuminaLabQuantizerProcessor);
`;

export interface StemMeterLevels {
  vocalLevel: number; // 0..1
  instrumentalLevel: number; // 0..1
}

export class LuminaAudioEngine {
  private audioEl: HTMLAudioElement;
  private ctx: AudioContext | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;

  // Master & Dual-Source Input Matrix (Original HTMLAudio vs AI-Separated Stems vs MV Video Audio)
  private originalInputGain: GainNode | null = null;
  private stemsMixGain: GainNode | null = null;
  private songMixGain: GainNode | null = null;
  private mvInputGain: GainNode | null = null;
  private mvSourceMap = new WeakMap<HTMLVideoElement, MediaElementAudioSourceNode>();
  private vocalGainNode: GainNode | null = null;
  private instrumentalGainNode: GainNode | null = null;
  private vocalAnalyser: AnalyserNode | null = null;
  private instrumentalAnalyser: AnalyserNode | null = null;
  private masterVolumeGain: GainNode | null = null;

  // Decoded AI Stem Buffers & Active Buffer Sources
  private stemsTrackId: string | null = null;
  private stemsLoadSeq = 0;
  private stopStemTimer: number | null = null;
  private vocalBuffer: AudioBuffer | null = null;
  private instrumentalBuffer: AudioBuffer | null = null;
  private vocalSource: AudioBufferSourceNode | null = null;
  private instrumentalSource: AudioBufferSourceNode | null = null;
  private stemAnchorAudioTime = 0;
  private stemAnchorCtxTime = 0;
  private stemsActivePlaying = false;
  private wasStemRouteActive = false;

  // Routing & Bypass
  private preGain: GainNode | null = null;
  private bypassGain: GainNode | null = null;
  private dspOutGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;

  // EQ & Tone nodes
  private eqFilters: BiquadFilterNode[] = [];
  private bassBoostFilter: BiquadFilterNode | null = null;
  private trebleBoostFilter: BiquadFilterNode | null = null;
  private vocalEnhanceFilter: BiquadFilterNode | null = null;

  // M/S Stereo Width, 3D Surround & Vocal/Background Matrix
  private midGain: GainNode | null = null;
  private sideGain: GainNode | null = null;
  private midHighpass: BiquadFilterNode | null = null;
  private midLowpass: BiquadFilterNode | null = null;
  private midVocalFilter: BiquadFilterNode | null = null;
  private surroundDelayR: DelayNode | null = null;
  private surroundDelayWet: GainNode | null = null;
  private crossfeedLtoR: GainNode | null = null;
  private crossfeedRtoL: GainNode | null = null;
  private crossfeedFilterL: BiquadFilterNode | null = null;
  private crossfeedFilterR: BiquadFilterNode | null = null;

  // Convolution Reverb
  private convolver: ConvolverNode | null = null;
  private reverbDryGain: GainNode | null = null;
  private reverbWetGain: GainNode | null = null;

  // Music Lab Real-Time Mastering & Experimental Chain
  private labPreGain: GainNode | null = null;
  private labBypassGain: GainNode | null = null;
  private labWetGain: GainNode | null = null;
  private labHpFilter: BiquadFilterNode | null = null;
  private labLpFilter: BiquadFilterNode | null = null;
  private labSubHarmonicFilter: BiquadFilterNode | null = null;
  private labMidFocusFilter: BiquadFilterNode | null = null;
  private labAirFilter: BiquadFilterNode | null = null;
  private labWaveShaper: WaveShaperNode | null = null;
  private labPostShaperGain: GainNode | null = null;
  private labQuantizerBypassGain: GainNode | null = null;
  private labQuantizerWetGain: GainNode | null = null;
  private labQuantizerNode: AudioWorkletNode | null = null;
  private labQuantizerLoading = false;
  private labQuantizerReady = false;
  private labCompressor: DynamicsCompressorNode | null = null;
  private labMidGain: GainNode | null = null;
  private labSideGain: GainNode | null = null;
  private labPhaseInvertRightGain: GainNode | null = null;
  private labHaasDelayR: DelayNode | null = null;
  private labEchoDelay: DelayNode | null = null;
  private labEchoFeedbackGain: GainNode | null = null;
  private labEchoWetGain: GainNode | null = null;
  private labEchoDryGain: GainNode | null = null;
  private labConvolver: ConvolverNode | null = null;
  private labReverbDryGain: GainNode | null = null;
  private labReverbWetGain: GainNode | null = null;
  private labPanner: StereoPannerNode | null = null;
  private labOutputTrimGain: GainNode | null = null;
  private lastLabTubeDrive = -1;
  private lastLabReverbDecay = -1;

  private freqBuffer: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(1024));
  private timeBuffer: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(2048));
  private stemTimeBuffer: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(512));
  private currentSettings: AudioDspSettings = DEFAULT_AUDIO_SETTINGS;
  private currentLabSettings: MusicLabSettings = DEFAULT_MUSIC_LAB_SETTINGS;
  private currentVolume = 0.85;
  private currentMuted = false;
  private currentObjectUrl: string | null = null;
  private primingAudio = false;
  private primingSeq = 0;
  private primingClearTimer: number | null = null;
  private playOpSeq = 0;
  private pendingPlayPromise: Promise<void> | null = null;
  private lastSongMixGain = -1;
  private lastMvMixGain = -1;

  public get isPriming(): boolean {
    return this.primingAudio;
  }

  constructor() {
    this.audioEl = new Audio();
    this.audioEl.crossOrigin = 'anonymous';
    this.audioEl.preload = 'auto';
    this.audioEl.setAttribute('playsinline', 'true');
  }

  public get element(): HTMLAudioElement {
    return this.audioEl;
  }

  public get sampleRate(): number {
    return this.ctx?.sampleRate || 44100;
  }

  public get loadedStemsTrackId(): string | null {
    return this.stemsTrackId;
  }

  public get hasLoadedStems(): boolean {
    return Boolean(this.vocalBuffer && this.instrumentalBuffer);
  }

  private createStereoImpulseResponse(
    ctx: AudioContext,
    duration = 1.8,
    decay = 2.6
  ): AudioBuffer {
    const rate = ctx.sampleRate;
    const length = Math.floor(rate * duration);
    const impulse = ctx.createBuffer(2, length, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        const env = Math.pow(1 - i / length, decay);
        const early = i < rate * 0.03 ? 0.65 : 1.0;
        data[i] = (Math.random() * 2 - 1) * env * early;
      }
    }
    return impulse;
  }

  public ensureInitialized(): AudioContext {
    if (this.ctx) return this.ctx;

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    const ctx = new AudioCtx({ latencyHint: 'playback' });
    this.ctx = ctx;

    this.sourceNode = ctx.createMediaElementSource(this.audioEl);
    // Keep HTMLAudioElement at unity gain so originalInputGain can cleanly mute it in Stem Mode
    this.audioEl.volume = 1;
    this.audioEl.muted = false;

    this.originalInputGain = ctx.createGain();
    this.originalInputGain.gain.value = 1;

    this.stemsMixGain = ctx.createGain();
    this.stemsMixGain.gain.value = 0;

    this.vocalGainNode = ctx.createGain();
    this.vocalGainNode.gain.value = 1;

    this.instrumentalGainNode = ctx.createGain();
    this.instrumentalGainNode.gain.value = 1;

    this.vocalAnalyser = ctx.createAnalyser();
    this.vocalAnalyser.fftSize = 512;
    this.vocalAnalyser.smoothingTimeConstant = 0.72;

    this.instrumentalAnalyser = ctx.createAnalyser();
    this.instrumentalAnalyser.fftSize = 512;
    this.instrumentalAnalyser.smoothingTimeConstant = 0.72;

    this.stemTimeBuffer = new Uint8Array(new ArrayBuffer(this.vocalAnalyser.fftSize));

    this.songMixGain = ctx.createGain();
    this.songMixGain.gain.value = 1;

    this.mvInputGain = ctx.createGain();
    this.mvInputGain.gain.value = 0;

    this.preGain = ctx.createGain();
    this.bypassGain = ctx.createGain();
    this.dspOutGain = ctx.createGain();
    this.compressor = ctx.createDynamicsCompressor();
    this.masterVolumeGain = ctx.createGain();
    this.masterVolumeGain.gain.value = this.currentMuted ? 0 : this.currentVolume;

    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.82;
    this.analyser.minDecibels = -95;
    this.analyser.maxDecibels = -12;

    this.freqBuffer = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
    this.timeBuffer = new Uint8Array(new ArrayBuffer(this.analyser.fftSize));

    // Original branch: Source -> originalInputGain -> songMixGain -> preGain
    this.sourceNode.connect(this.originalInputGain);
    this.originalInputGain.connect(this.songMixGain);

    // AI Stems branch: vocalGain -> vocalAnalyser -> stemsMixGain -> songMixGain -> preGain
    //                  instrumentalGain -> instrumentalAnalyser -> stemsMixGain -> songMixGain -> preGain
    this.vocalGainNode.connect(this.vocalAnalyser);
    this.vocalAnalyser.connect(this.stemsMixGain);

    this.instrumentalGainNode.connect(this.instrumentalAnalyser);
    this.instrumentalAnalyser.connect(this.stemsMixGain);

    this.stemsMixGain.connect(this.songMixGain);
    this.songMixGain.connect(this.preGain);

    // MV Video audio branch -> mvInputGain -> preGain (shares exact EQ / Surround / Reverb / Limiter DSP!)
    this.mvInputGain.connect(this.preGain);

    // Direct bypass branch -> Compressor
    this.preGain.connect(this.bypassGain);
    this.bypassGain.connect(this.compressor);

    // 7-band Graphic EQ
    this.eqFilters = EQ_BANDS.map((band, idx) => {
      const f = ctx.createBiquadFilter();
      f.type = idx === 0 ? 'lowshelf' : idx === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking';
      f.frequency.value = band.freq;
      f.Q.value = idx === 0 || idx === EQ_BANDS.length - 1 ? 0.75 : 1.25;
      f.gain.value = 0;
      return f;
    });

    // Tone shapers
    this.bassBoostFilter = ctx.createBiquadFilter();
    this.bassBoostFilter.type = 'lowshelf';
    this.bassBoostFilter.frequency.value = 85;
    this.bassBoostFilter.gain.value = 0;

    this.trebleBoostFilter = ctx.createBiquadFilter();
    this.trebleBoostFilter.type = 'highshelf';
    this.trebleBoostFilter.frequency.value = 8200;
    this.trebleBoostFilter.gain.value = 0;

    this.vocalEnhanceFilter = ctx.createBiquadFilter();
    this.vocalEnhanceFilter.type = 'peaking';
    this.vocalEnhanceFilter.frequency.value = 2800;
    this.vocalEnhanceFilter.Q.value = 1.1;
    this.vocalEnhanceFilter.gain.value = 0;

    // Chain PreGain -> EQ -> Bass -> Treble -> Vocal
    let prev: AudioNode = this.preGain;
    for (const eq of this.eqFilters) {
      prev.connect(eq);
      prev = eq;
    }
    prev.connect(this.bassBoostFilter);
    this.bassBoostFilter.connect(this.trebleBoostFilter);
    this.trebleBoostFilter.connect(this.vocalEnhanceFilter);

    // M/S Stereo Spatializer & 3D Surround
    const splitter = ctx.createChannelSplitter(2);
    const merger = ctx.createChannelMerger(2);

    this.vocalEnhanceFilter.connect(splitter);

    const lToMid = ctx.createGain();
    lToMid.gain.value = 0.5;
    const rToMid = ctx.createGain();
    rToMid.gain.value = 0.5;
    this.midGain = ctx.createGain();
    this.midGain.gain.value = 1.0;

    splitter.connect(lToMid, 0);
    splitter.connect(rToMid, 1);
    lToMid.connect(this.midGain);
    rToMid.connect(this.midGain);

    const lToSide = ctx.createGain();
    lToSide.gain.value = 0.5;
    const rToSide = ctx.createGain();
    rToSide.gain.value = -0.5;
    this.sideGain = ctx.createGain();
    this.sideGain.gain.value = 1.0;

    splitter.connect(lToSide, 0);
    splitter.connect(rToSide, 1);
    lToSide.connect(this.sideGain);
    rToSide.connect(this.sideGain);

    const sideInvert = ctx.createGain();
    sideInvert.gain.value = -1;
    this.sideGain.connect(sideInvert);

    this.surroundDelayR = ctx.createDelay(0.05);
    this.surroundDelayR.delayTime.value = 0.0014;
    this.surroundDelayWet = ctx.createGain();
    this.surroundDelayWet.gain.value = 0;
    sideInvert.connect(this.surroundDelayR);
    this.surroundDelayR.connect(this.surroundDelayWet);

    this.midHighpass = ctx.createBiquadFilter();
    this.midHighpass.type = 'highpass';
    this.midHighpass.frequency.value = 20;
    this.midHighpass.Q.value = 0.7;

    this.midLowpass = ctx.createBiquadFilter();
    this.midLowpass.type = 'lowpass';
    this.midLowpass.frequency.value = 20000;
    this.midLowpass.Q.value = 0.7;

    this.midVocalFilter = ctx.createBiquadFilter();
    this.midVocalFilter.type = 'peaking';
    this.midVocalFilter.frequency.value = 1250;
    this.midVocalFilter.Q.value = 0.6;
    this.midVocalFilter.gain.value = 0;

    this.midGain.connect(this.midHighpass);
    this.midHighpass.connect(this.midLowpass);
    this.midLowpass.connect(this.midVocalFilter);

    this.midVocalFilter.connect(merger, 0, 0);
    this.midVocalFilter.connect(merger, 0, 1);

    this.sideGain.connect(merger, 0, 0);
    sideInvert.connect(merger, 0, 1);
    this.surroundDelayWet.connect(merger, 0, 1);

    // Headphone crossfeed
    this.crossfeedFilterL = ctx.createBiquadFilter();
    this.crossfeedFilterL.type = 'lowpass';
    this.crossfeedFilterL.frequency.value = 720;
    this.crossfeedFilterR = ctx.createBiquadFilter();
    this.crossfeedFilterR.type = 'lowpass';
    this.crossfeedFilterR.frequency.value = 720;

    const cfDelayL = ctx.createDelay(0.02);
    cfDelayL.delayTime.value = 0.00028;
    const cfDelayR = ctx.createDelay(0.02);
    cfDelayR.delayTime.value = 0.00028;

    this.crossfeedLtoR = ctx.createGain();
    this.crossfeedLtoR.gain.value = 0;
    this.crossfeedRtoL = ctx.createGain();
    this.crossfeedRtoL.gain.value = 0;

    splitter.connect(this.crossfeedFilterL, 0);
    this.crossfeedFilterL.connect(cfDelayL);
    cfDelayL.connect(this.crossfeedLtoR);
    this.crossfeedLtoR.connect(merger, 0, 1);

    splitter.connect(this.crossfeedFilterR, 1);
    this.crossfeedFilterR.connect(cfDelayR);
    cfDelayR.connect(this.crossfeedRtoL);
    this.crossfeedRtoL.connect(merger, 0, 0);

    // Convolution Reverb Stage
    this.reverbDryGain = ctx.createGain();
    this.reverbDryGain.gain.value = 1;
    this.reverbWetGain = ctx.createGain();
    this.reverbWetGain.gain.value = 0;

    this.convolver = ctx.createConvolver();
    this.convolver.buffer = this.createStereoImpulseResponse(ctx, 1.85, 2.5);

    merger.connect(this.reverbDryGain);
    this.reverbDryGain.connect(this.dspOutGain);

    merger.connect(this.convolver);
    this.convolver.connect(this.reverbWetGain);
    this.reverbWetGain.connect(this.dspOutGain);

    this.dspOutGain.connect(this.compressor);

    // Output protection Limiter -> Music Lab Chain -> Master Volume -> Analyser -> Speakers
    this.labPreGain = ctx.createGain();
    this.labBypassGain = ctx.createGain();
    this.labBypassGain.gain.value = 1;
    this.labWetGain = ctx.createGain();
    this.labWetGain.gain.value = 0;

    this.compressor.connect(this.labPreGain);
    this.labPreGain.connect(this.labBypassGain);
    this.labBypassGain.connect(this.masterVolumeGain);

    // Music Lab filters & saturation
    this.labHpFilter = ctx.createBiquadFilter();
    this.labHpFilter.type = 'highpass';
    this.labHpFilter.frequency.value = 20;
    this.labHpFilter.Q.value = 0.7;

    this.labLpFilter = ctx.createBiquadFilter();
    this.labLpFilter.type = 'lowpass';
    this.labLpFilter.frequency.value = 20000;
    this.labLpFilter.Q.value = 0.7;

    this.labSubHarmonicFilter = ctx.createBiquadFilter();
    this.labSubHarmonicFilter.type = 'lowshelf';
    this.labSubHarmonicFilter.frequency.value = 68;
    this.labSubHarmonicFilter.gain.value = 0;

    this.labMidFocusFilter = ctx.createBiquadFilter();
    this.labMidFocusFilter.type = 'peaking';
    this.labMidFocusFilter.frequency.value = 1400;
    this.labMidFocusFilter.Q.value = 1.1;
    this.labMidFocusFilter.gain.value = 0;

    this.labAirFilter = ctx.createBiquadFilter();
    this.labAirFilter.type = 'highshelf';
    this.labAirFilter.frequency.value = 10500;
    this.labAirFilter.gain.value = 0;

    this.labWaveShaper = ctx.createWaveShaper();
    this.labWaveShaper.oversample = '2x';
    this.labWaveShaper.curve = buildTubeSaturationCurve(0);
    this.lastLabTubeDrive = 0;

    this.labPostShaperGain = ctx.createGain();
    this.labQuantizerBypassGain = ctx.createGain();
    this.labQuantizerBypassGain.gain.value = 1;
    this.labQuantizerWetGain = ctx.createGain();
    this.labQuantizerWetGain.gain.value = 0;

    this.labCompressor = ctx.createDynamicsCompressor();
    this.labCompressor.threshold.value = -12;
    this.labCompressor.ratio.value = 2.2;
    this.labCompressor.attack.value = 0.01;
    this.labCompressor.release.value = 0.16;

    this.labPreGain.connect(this.labHpFilter);
    this.labHpFilter.connect(this.labLpFilter);
    this.labLpFilter.connect(this.labSubHarmonicFilter);
    this.labSubHarmonicFilter.connect(this.labMidFocusFilter);
    this.labMidFocusFilter.connect(this.labAirFilter);
    this.labAirFilter.connect(this.labWaveShaper);
    this.labWaveShaper.connect(this.labPostShaperGain);

    this.labPostShaperGain.connect(this.labQuantizerBypassGain);
    this.labQuantizerBypassGain.connect(this.labCompressor);

    // Music Lab M/S Stereo Width, Mono Fold, Phase Invert & Haas Delay
    const labSplitter = ctx.createChannelSplitter(2);
    const labMerger = ctx.createChannelMerger(2);
    this.labCompressor.connect(labSplitter);

    const labLToMid = ctx.createGain();
    labLToMid.gain.value = 0.5;
    const labRToMid = ctx.createGain();
    labRToMid.gain.value = 0.5;
    this.labMidGain = ctx.createGain();
    this.labMidGain.gain.value = 1;
    labSplitter.connect(labLToMid, 0);
    labSplitter.connect(labRToMid, 1);
    labLToMid.connect(this.labMidGain);
    labRToMid.connect(this.labMidGain);

    const labLToSide = ctx.createGain();
    labLToSide.gain.value = 0.5;
    const labRToSide = ctx.createGain();
    labRToSide.gain.value = -0.5;
    this.labSideGain = ctx.createGain();
    this.labSideGain.gain.value = 1;
    labSplitter.connect(labLToSide, 0);
    labSplitter.connect(labRToSide, 1);
    labLToSide.connect(this.labSideGain);
    labRToSide.connect(this.labSideGain);

    const labSideInvert = ctx.createGain();
    labSideInvert.gain.value = -1;
    this.labSideGain.connect(labSideInvert);

    // Left output = Mid + Side
    this.labMidGain.connect(labMerger, 0, 0);
    this.labSideGain.connect(labMerger, 0, 0);

    // Right output = (Mid - Side) -> Phase Invert -> Haas Delay
    const labRightPre = ctx.createGain();
    this.labMidGain.connect(labRightPre);
    labSideInvert.connect(labRightPre);
    this.labPhaseInvertRightGain = ctx.createGain();
    this.labPhaseInvertRightGain.gain.value = 1;
    this.labHaasDelayR = ctx.createDelay(0.06);
    this.labHaasDelayR.delayTime.value = 0;
    labRightPre.connect(this.labPhaseInvertRightGain);
    this.labPhaseInvertRightGain.connect(this.labHaasDelayR);
    this.labHaasDelayR.connect(labMerger, 0, 1);

    // Music Lab Echo Delay
    this.labEchoDryGain = ctx.createGain();
    this.labEchoDryGain.gain.value = 1;
    this.labEchoWetGain = ctx.createGain();
    this.labEchoWetGain.gain.value = 0;
    this.labEchoDelay = ctx.createDelay(1.0);
    this.labEchoDelay.delayTime.value = 0.22;
    this.labEchoFeedbackGain = ctx.createGain();
    this.labEchoFeedbackGain.gain.value = 0.25;

    const labEchoMerge = ctx.createGain();
    labMerger.connect(this.labEchoDryGain);
    this.labEchoDryGain.connect(labEchoMerge);

    labMerger.connect(this.labEchoDelay);
    this.labEchoDelay.connect(this.labEchoFeedbackGain);
    this.labEchoFeedbackGain.connect(this.labEchoDelay);
    this.labEchoDelay.connect(this.labEchoWetGain);
    this.labEchoWetGain.connect(labEchoMerge);

    // Music Lab Reverb
    this.labReverbDryGain = ctx.createGain();
    this.labReverbDryGain.gain.value = 1;
    this.labReverbWetGain = ctx.createGain();
    this.labReverbWetGain.gain.value = 0;
    this.labConvolver = ctx.createConvolver();
    this.labConvolver.buffer = this.createStereoImpulseResponse(ctx, 1.8, 2.4);
    this.lastLabReverbDecay = 1.8;

    const labReverbMerge = ctx.createGain();
    labEchoMerge.connect(this.labReverbDryGain);
    this.labReverbDryGain.connect(labReverbMerge);
    labEchoMerge.connect(this.labConvolver);
    this.labConvolver.connect(this.labReverbWetGain);
    this.labReverbWetGain.connect(labReverbMerge);

    // Music Lab Stereo Pan + Output Trim -> labWetGain -> masterVolumeGain
    this.labPanner = ctx.createStereoPanner();
    this.labPanner.pan.value = 0;
    this.labOutputTrimGain = ctx.createGain();
    this.labOutputTrimGain.gain.value = 1;

    labReverbMerge.connect(this.labPanner);
    this.labPanner.connect(this.labOutputTrimGain);
    this.labOutputTrimGain.connect(this.labWetGain);
    this.labWetGain.connect(this.masterVolumeGain);

    this.masterVolumeGain.connect(this.analyser);
    this.analyser.connect(ctx.destination);

    this.applySettings(this.currentSettings);
    this.applyMusicLabSettings(this.currentLabSettings);
    return ctx;
  }

  public async resumeContext(): Promise<void> {
    const ctx = this.ensureInitialized();
    if (ctx.state === 'suspended') {
      await Promise.race([
        ctx.resume(),
        new Promise<void>((resolve) => window.setTimeout(resolve, 600)),
      ]);
    }
  }

  /**
   * Must be called synchronously inside a click/tap handler BEFORE any async IndexedDB awaits,
   * so mobile/tablet Chromium binds transient user activation cleanly without disturbing an already-loaded track.
   */
  public unlockInUserGesture(): void {
    try {
      const ctx = this.ensureInitialized();
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      // Only run silent WAV unlock on audioEl when no track src is loaded yet;
      // calling play() on an already-loaded element synchronously flips el.paused=false and races togglePlayPause.
      if (this.audioEl.src || !this.audioEl.paused) return;

      const seq = ++this.primingSeq;
      if (this.primingClearTimer !== null) {
        window.clearTimeout(this.primingClearTimer);
        this.primingClearTimer = null;
      }
      this.primingAudio = true;

      const prevMuted = this.audioEl.muted;
      this.audioEl.muted = true;
      // 0.05s silent PCM WAV data URI unlocks HTMLAudioElement activation without touching real track blob
      this.audioEl.src =
        'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

      const opAtStart = this.playOpSeq;
      const p = this.audioEl.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          if (this.playOpSeq === opAtStart) {
            this.audioEl.pause();
            this.audioEl.removeAttribute('src');
          }
        })
          .catch(() => {})
          .finally(() => {
            this.audioEl.muted = prevMuted;
            this.scheduleClearPriming(seq);
          });
      } else {
        this.audioEl.muted = prevMuted;
        this.scheduleClearPriming(seq);
      }
    } catch {
      // ignore unlock errors
    }
  }

  private scheduleClearPriming(seq: number): void {
    if (this.primingClearTimer !== null) {
      window.clearTimeout(this.primingClearTimer);
    }
    this.primingClearTimer = window.setTimeout(() => {
      this.primingClearTimer = null;
      if (this.primingSeq === seq) {
        this.primingAudio = false;
      }
    }, 80);
  }

  private clearStopStemTimer(): void {
    if (this.stopStemTimer !== null) {
      window.clearTimeout(this.stopStemTimer);
      this.stopStemTimer = null;
    }
  }

  private stopStemSources(): void {
    this.clearStopStemTimer();
    this.stemsActivePlaying = false;
    if (this.vocalSource) {
      try {
        this.vocalSource.stop();
        this.vocalSource.disconnect();
      } catch {
        // already stopped
      }
      this.vocalSource = null;
    }
    if (this.instrumentalSource) {
      try {
        this.instrumentalSource.stop();
        this.instrumentalSource.disconnect();
      } catch {
        // already stopped
      }
      this.instrumentalSource = null;
    }
  }

  private startStemSourcesAt(offsetSec: number): void {
    if (
      !this.ctx ||
      !this.vocalBuffer ||
      !this.instrumentalBuffer ||
      !this.vocalGainNode ||
      !this.instrumentalGainNode
    ) {
      return;
    }

    this.stopStemSources();

    const maxDur = Math.min(this.vocalBuffer.duration, this.instrumentalBuffer.duration);
    if (maxDur <= 0.02) return;
    const clampedOffset = Math.max(0, Math.min(offsetSec, maxDur - 0.02));
    const rate = this.getEffectivePlaybackRate();

    const vSrc = this.ctx.createBufferSource();
    vSrc.buffer = this.vocalBuffer;
    vSrc.playbackRate.value = rate;
    if (this.currentLabSettings.enabled && this.currentLabSettings.preservesPitch) {
      vSrc.detune.value = this.currentLabSettings.fineTuneCents || 0;
    }
    vSrc.connect(this.vocalGainNode);

    const iSrc = this.ctx.createBufferSource();
    iSrc.buffer = this.instrumentalBuffer;
    iSrc.playbackRate.value = rate;
    if (this.currentLabSettings.enabled && this.currentLabSettings.preservesPitch) {
      iSrc.detune.value = this.currentLabSettings.fineTuneCents || 0;
    }
    iSrc.connect(this.instrumentalGainNode);

    const startAt = this.ctx.currentTime + 0.015;
    vSrc.start(startAt, clampedOffset);
    iSrc.start(startAt, clampedOffset);

    this.vocalSource = vSrc;
    this.instrumentalSource = iSrc;
    this.stemAnchorAudioTime = clampedOffset;
    this.stemAnchorCtxTime = startAt;
    this.stemsActivePlaying = true;
  }

  public async loadStems(
    trackId: string,
    vocalBlob: Blob,
    instrumentalBlob: Blob
  ): Promise<void> {
    if (this.stemsTrackId === trackId && this.vocalBuffer && this.instrumentalBuffer) {
      return;
    }
    const loadSeq = ++this.stemsLoadSeq;
    const ctx = this.ensureInitialized();
    const [vArr, iArr] = await Promise.all([
      vocalBlob.arrayBuffer(),
      instrumentalBlob.arrayBuffer(),
    ]);
    if (loadSeq !== this.stemsLoadSeq) return;

    const [vBuf, iBuf] = await Promise.all([
      ctx.decodeAudioData(vArr),
      ctx.decodeAudioData(iArr),
    ]);
    if (loadSeq !== this.stemsLoadSeq) return;

    this.stopStemSources();
    this.stemsTrackId = trackId;
    this.vocalBuffer = vBuf;
    this.instrumentalBuffer = iBuf;

    this.applySettings(this.currentSettings);
    if (
      this.currentSettings.stemModeActive &&
      !this.audioEl.paused &&
      !this.stemsActivePlaying
    ) {
      this.startStemSourcesAt(this.audioEl.currentTime || 0);
    }
  }

  public clearStems(): void {
    this.stemsLoadSeq++;
    const hadStems =
      this.stemsTrackId !== null ||
      this.vocalBuffer !== null ||
      this.instrumentalBuffer !== null ||
      this.stemsActivePlaying;
    this.stopStemSources();
    this.stemsTrackId = null;
    this.vocalBuffer = null;
    this.instrumentalBuffer = null;
    if (hadStems) {
      this.applySettings(this.currentSettings);
    }
  }

  /**
   * Keeps dual AudioBufferSourceNode stems tightly locked to HTMLAudioElement timeline.
   */
  public syncStemsIfNeeded(): void {
    if (
      !this.ctx ||
      !this.stemsActivePlaying ||
      !this.currentSettings.stemModeActive ||
      this.audioEl.paused ||
      this.audioEl.seeking ||
      !this.vocalBuffer ||
      !this.instrumentalBuffer
    ) {
      return;
    }

    const rate = this.getEffectivePlaybackRate();
    if (this.vocalSource && Math.abs(this.vocalSource.playbackRate.value - rate) > 0.001) {
      this.vocalSource.playbackRate.value = rate;
    }
    if (
      this.instrumentalSource &&
      Math.abs(this.instrumentalSource.playbackRate.value - rate) > 0.001
    ) {
      this.instrumentalSource.playbackRate.value = rate;
    }

    const elapsedSinceAnchor = Math.max(0, this.ctx.currentTime - this.stemAnchorCtxTime);
    const stemExpectedTime = this.stemAnchorAudioTime + elapsedSinceAnchor * rate;
    const elTime = this.audioEl.currentTime || 0;
    if (Math.abs(stemExpectedTime - elTime) > 0.08) {
      this.startStemSourcesAt(elTime);
    }
  }

  public loadBlob(blob: Blob): string {
    this.playOpSeq++;
    this.primingAudio = false;
    if (this.primingClearTimer !== null) {
      window.clearTimeout(this.primingClearTimer);
      this.primingClearTimer = null;
    }
    this.audioEl.pause();
    this.clearStems();
    if (this.currentObjectUrl) {
      URL.revokeObjectURL(this.currentObjectUrl);
      this.currentObjectUrl = null;
    }
    const url = URL.createObjectURL(blob);
    this.currentObjectUrl = url;
    this.audioEl.src = url;
    this.audioEl.load();
    this.applyPlaybackSpeedAndPitchToEl();
    return url;
  }

  public async play(): Promise<void> {
    const op = ++this.playOpSeq;
    // Cancel any lingering priming state so real playback events propagate immediately
    this.primingSeq++;
    this.primingAudio = false;
    if (this.primingClearTimer !== null) {
      window.clearTimeout(this.primingClearTimer);
      this.primingClearTimer = null;
    }

    this.audioEl.muted = false;
    await this.resumeContext();
    if (op !== this.playOpSeq || !this.audioEl.src) return;

    const attemptPlay = async (): Promise<void> => {
      const promise = this.audioEl.play();
      this.pendingPlayPromise = promise;
      try {
        await promise;
      } finally {
        if (this.pendingPlayPromise === promise) {
          this.pendingPlayPromise = null;
        }
      }
    };

    try {
      await attemptPlay();
    } catch (err) {
      if (op !== this.playOpSeq) {
        return;
      }
      // If a priming pause/seek/load raced with play() via AbortError, retry once cleanly
      if (err instanceof DOMException && err.name === 'AbortError') {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 45));
        if (op !== this.playOpSeq || !this.audioEl.src) return;
        if (this.audioEl.paused) {
          await attemptPlay();
        }
      } else {
        throw err;
      }
    }

    if (op !== this.playOpSeq) {
      this.audioEl.pause();
      return;
    }

    if (
      this.currentSettings.stemModeActive &&
      this.vocalBuffer &&
      this.instrumentalBuffer
    ) {
      this.startStemSourcesAt(this.audioEl.currentTime || 0);
    }
  }

  public pause(): void {
    const op = ++this.playOpSeq;
    this.primingSeq++;
    this.primingAudio = false;
    if (this.primingClearTimer !== null) {
      window.clearTimeout(this.primingClearTimer);
      this.primingClearTimer = null;
    }
    this.stopStemSources();
    const pending = this.pendingPlayPromise;
    if (pending) {
      pending
        .catch(() => {})
        .finally(() => {
          if (op === this.playOpSeq) {
            this.audioEl.pause();
          }
        });
      return;
    }
    this.audioEl.pause();
  }

  public seek(timeSec: number): void {
    if (!Number.isFinite(timeSec)) return;
    const clamped = Math.max(
      0,
      Math.min(timeSec, this.audioEl.duration || timeSec)
    );
    this.audioEl.currentTime = clamped;
    if (
      this.currentSettings.stemModeActive &&
      this.vocalBuffer &&
      this.instrumentalBuffer &&
      !this.audioEl.paused
    ) {
      this.startStemSourcesAt(clamped);
    }
  }

  public canUseWebAudioForSrc(src: string): boolean {
    if (!src) return false;
    if (src.startsWith('blob:') || src.startsWith('data:')) return true;
    try {
      const parsed = new URL(src, window.location.href);
      return parsed.origin === window.location.origin;
    } catch {
      return false;
    }
  }

  /**
   * Routes an HTMLVideoElement through the exact same Web Audio DSP chain
   * (EQ, 3D Surround, Vocal/Bass/Treble, Reverb, Loudness Normalization) so MV audio
   * matches the user's configured sound quality.
   */
  public attachMvVideoElement(video: HTMLVideoElement, src: string): boolean {
    if (!this.canUseWebAudioForSrc(src)) {
      return false;
    }
    try {
      const ctx = this.ensureInitialized();
      if (!this.mvInputGain) return false;
      let node = this.mvSourceMap.get(video);
      if (!node) {
        node = ctx.createMediaElementSource(video);
        node.connect(this.mvInputGain);
        this.mvSourceMap.set(video, node);
      }
      video.muted = false;
      video.volume = 1;
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Unlocks & pre-buffers HTMLAudioElement inside a user gesture while songMixGain is muted (0),
   * so delayed intro->song handoff starts instantaneously with zero autoplay block or decode hiccup.
   */
  public async primeForDelayedPlayback(): Promise<void> {
    const op = ++this.playOpSeq;
    const pSeq = ++this.primingSeq;
    if (this.primingClearTimer !== null) {
      window.clearTimeout(this.primingClearTimer);
      this.primingClearTimer = null;
    }
    const ctx = this.ensureInitialized();
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    if (op !== this.playOpSeq) return;
    if (this.songMixGain) {
      this.songMixGain.gain.cancelScheduledValues(ctx.currentTime);
      this.songMixGain.gain.setValueAtTime(0, ctx.currentTime);
    }
    if (!this.audioEl.src) return;
    this.audioEl.muted = false;
    this.primingAudio = true;
    try {
      this.audioEl.currentTime = 0;
      const promise = this.audioEl.play();
      this.pendingPlayPromise = promise;
      try {
        await promise;
      } finally {
        if (this.pendingPlayPromise === promise) {
          this.pendingPlayPromise = null;
        }
      }
      if (op === this.playOpSeq) {
        this.audioEl.pause();
        this.audioEl.currentTime = 0;
      }
    } catch {
      // Ignore AbortError or metadata not yet buffered
    } finally {
      this.scheduleClearPriming(pSeq);
    }
  }

  /**
   * Smoothly crossfades song audio vs MV audio via Web Audio GainNodes without pops or abrupt gaps.
   */
  public setTheaterMixGains(songGain: number, mvGain: number, timeConstantSec = 0.018): void {
    if (!this.ctx) return;
    const s = Math.max(0, Math.min(1, Number.isFinite(songGain) ? songGain : 1));
    const m = Math.max(0, Math.min(1, Number.isFinite(mvGain) ? mvGain : 0));
    if (
      Math.abs(s - this.lastSongMixGain) < 0.0005 &&
      Math.abs(m - this.lastMvMixGain) < 0.0005
    ) {
      return;
    }
    this.lastSongMixGain = s;
    this.lastMvMixGain = m;
    const now = this.ctx.currentTime;
    const tc = Math.max(0.005, timeConstantSec);
    this.songMixGain?.gain.setTargetAtTime(s, now, tc);
    this.mvInputGain?.gain.setTargetAtTime(m, now, tc);
  }

  public setVolume(volume: number, muted: boolean): void {
    const clamped = Math.max(0, Math.min(1, volume));
    this.currentVolume = clamped;
    this.currentMuted = muted;

    if (this.ctx && this.masterVolumeGain) {
      this.audioEl.volume = 1;
      this.audioEl.muted = false;
      this.masterVolumeGain.gain.setTargetAtTime(
        muted ? 0 : clamped,
        this.ctx.currentTime,
        0.02
      );
    } else {
      this.audioEl.volume = clamped;
      this.audioEl.muted = muted;
    }
  }

  public applySettings(settings: AudioDspSettings): void {
    this.currentSettings = settings;
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const tc = 0.04; // smooth 40ms parameter ramp prevents zipper clicks
    const gainTc = 0.025; // responsive 25ms anti-pop gain ramp for stem sliders

    // Dual-Stem vs Original Input Crossfade
    const stemsReady = Boolean(this.vocalBuffer && this.instrumentalBuffer);
    const useStems = Boolean(settings.stemModeActive && stemsReady);

    this.originalInputGain?.gain.setTargetAtTime(useStems ? 0 : 1, now, gainTc);
    this.stemsMixGain?.gain.setTargetAtTime(useStems ? 1 : 0, now, gainTc);

    // Individual Vocal (0..200%) and Instrumental (0..200%) GainNodes
    const vLevel = settings.vocalMuted
      ? 0
      : Math.max(0, Math.min(2, (settings.vocalGain ?? 100) / 100));
    const iLevel = settings.instrumentalMuted
      ? 0
      : Math.max(0, Math.min(2, (settings.instrumentalGain ?? 100) / 100));

    this.vocalGainNode?.gain.setTargetAtTime(vLevel, now, gainTc);
    this.instrumentalGainNode?.gain.setTargetAtTime(iLevel, now, gainTc);

    if (useStems) {
      this.clearStopStemTimer();
      if ((!this.wasStemRouteActive || !this.stemsActivePlaying) && !this.audioEl.paused) {
        this.startStemSourcesAt(this.audioEl.currentTime || 0);
      }
    } else if (!useStems && this.wasStemRouteActive) {
      // Stop stem sources gracefully right after 25ms crossfade completes
      this.clearStopStemTimer();
      this.stopStemTimer = window.setTimeout(() => {
        this.stopStemTimer = null;
        if (!this.currentSettings.stemModeActive || !this.hasLoadedStems) {
          this.stopStemSources();
        }
      }, 90);
    }
    this.wasStemRouteActive = useStems;

    // Original quality mode or master DSP disabled -> clean bypass
    const dspActive = settings.masterEnabled && settings.qualityMode !== 'original';

    this.bypassGain?.gain.setTargetAtTime(dspActive ? 0 : 1, now, tc);
    this.dspOutGain?.gain.setTargetAtTime(dspActive ? 1 : 0, now, tc);

    // 7-Band EQ
    this.eqFilters.forEach((filter, idx) => {
      const gainVal = Math.max(-12, Math.min(12, settings.eqGains[idx] || 0));
      filter.gain.setTargetAtTime(gainVal, now, tc);
    });

    // Bass, Treble, Vocal
    this.bassBoostFilter?.gain.setTargetAtTime(
      Math.max(0, Math.min(12, settings.bassBoost)),
      now,
      tc
    );
    this.trebleBoostFilter?.gain.setTargetAtTime(
      Math.max(0, Math.min(12, settings.trebleBoost)),
      now,
      tc
    );
    this.vocalEnhanceFilter?.gain.setTargetAtTime(
      Math.max(0, Math.min(10, settings.vocalEnhance)),
      now,
      tc
    );

    // Stereo Width + 3D Surround + M/S balance (disabled automatically when true AI stems are active)
    const baseWidth = settings.stereoWidth / 50;
    let sideMultiplier = baseWidth;
    let midMultiplier = 1.0;

    const vbBalance = useStems
      ? 0
      : Math.max(-100, Math.min(100, settings.vocalAccompanimentBalance || 0));
    const leftRatio = vbBalance < 0 ? Math.abs(vbBalance) / 100 : 0;
    const rightRatio = vbBalance > 0 ? vbBalance / 100 : 0;

    if (settings.surroundEnabled) {
      const sWidth = settings.surroundWidth / 100;
      const sInt = settings.surroundIntensity / 100;
      sideMultiplier = baseWidth * (1 + sWidth * 0.65 + sInt * 0.45);
      midMultiplier = Math.max(0.75, 1.0 - sInt * 0.14);

      const surroundScale = 1 - rightRatio;
      this.surroundDelayWet?.gain.setTargetAtTime(sInt * 0.35 * surroundScale, now, tc);
      const cfLevel = (settings.headphoneOptimize ? 0.14 + sInt * 0.1 : 0) * surroundScale;
      this.crossfeedLtoR?.gain.setTargetAtTime(cfLevel, now, tc);
      this.crossfeedRtoL?.gain.setTargetAtTime(cfLevel, now, tc);
    } else {
      this.surroundDelayWet?.gain.setTargetAtTime(0, now, tc);
      this.crossfeedLtoR?.gain.setTargetAtTime(0, now, tc);
      this.crossfeedRtoL?.gain.setTargetAtTime(0, now, tc);
    }

    if (leftRatio > 0) {
      midMultiplier *= 1 - leftRatio * 0.86;
      sideMultiplier *= 1 + leftRatio * 0.38;
      this.midHighpass?.frequency.setTargetAtTime(20, now, tc);
      this.midLowpass?.frequency.setTargetAtTime(20000, now, tc);
      this.midVocalFilter?.frequency.setTargetAtTime(1250, now, tc);
      this.midVocalFilter?.Q.setTargetAtTime(0.55, now, tc);
      this.midVocalFilter?.gain.setTargetAtTime(-24 * leftRatio, now, tc);
    } else if (rightRatio > 0) {
      sideMultiplier *= 1 - rightRatio * 0.96;
      midMultiplier *= 1 + rightRatio * 0.18;
      this.midHighpass?.frequency.setTargetAtTime(20 + rightRatio * 200, now, tc);
      this.midLowpass?.frequency.setTargetAtTime(
        20000 * Math.pow(5600 / 20000, rightRatio),
        now,
        tc
      );
      this.midVocalFilter?.frequency.setTargetAtTime(1850, now, tc);
      this.midVocalFilter?.Q.setTargetAtTime(0.7, now, tc);
      this.midVocalFilter?.gain.setTargetAtTime(3.5 * rightRatio, now, tc);
    } else {
      this.midHighpass?.frequency.setTargetAtTime(20, now, tc);
      this.midLowpass?.frequency.setTargetAtTime(20000, now, tc);
      this.midVocalFilter?.gain.setTargetAtTime(0, now, tc);
    }

    this.midGain?.gain.setTargetAtTime(midMultiplier, now, tc);
    this.sideGain?.gain.setTargetAtTime(Math.min(2.4, sideMultiplier), now, tc);

    // Reverb wet/dry
    const wet = Math.max(0, Math.min(0.65, (settings.reverbMix / 100) * 0.65));
    this.reverbDryGain?.gain.setTargetAtTime(1 - wet * 0.35, now, tc);
    this.reverbWetGain?.gain.setTargetAtTime(wet, now, tc);

    // Anti-clipping compressor + optional loudness normalization
    if (this.compressor) {
      if (settings.loudnessNormalization && dspActive) {
        this.compressor.threshold.setTargetAtTime(-16, now, tc);
        this.compressor.knee.setTargetAtTime(14, now, tc);
        this.compressor.ratio.setTargetAtTime(4, now, tc);
        this.compressor.attack.setTargetAtTime(0.005, now, tc);
        this.compressor.release.setTargetAtTime(0.18, now, tc);
        this.preGain?.gain.setTargetAtTime(1.08, now, tc);
      } else {
        this.compressor.threshold.setTargetAtTime(-1.5, now, tc);
        this.compressor.knee.setTargetAtTime(2, now, tc);
        this.compressor.ratio.setTargetAtTime(12, now, tc);
        this.compressor.attack.setTargetAtTime(0.002, now, tc);
        this.compressor.release.setTargetAtTime(0.1, now, tc);
        this.preGain?.gain.setTargetAtTime(1.0, now, tc);
      }
    }
  }

  private getEffectivePlaybackRate(): number {
    const lab = this.currentLabSettings;
    if (!lab.enabled) return 1;
    if (lab.preservesPitch) {
      return lab.playbackRate || 1;
    }
    const detuneFactor = Math.pow(2, (lab.fineTuneCents || 0) / 1200);
    return Math.max(0.25, Math.min(4.0, (lab.playbackRate || 1) * detuneFactor));
  }

  private applyPlaybackSpeedAndPitchToEl(): void {
    const lab = this.currentLabSettings;
    const targetRate = this.getEffectivePlaybackRate();
    const preserve = lab.enabled ? Boolean(lab.preservesPitch) : true;
    const el = this.audioEl as HTMLAudioElement & {
      preservesPitch?: boolean;
      mozPreservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
    };
    if (Math.abs((el.playbackRate || 1) - targetRate) > 0.001) {
      el.playbackRate = targetRate;
    }
    el.preservesPitch = preserve;
    el.mozPreservesPitch = preserve;
    el.webkitPreservesPitch = preserve;

    if (this.ctx) {
      const detune = lab.enabled && lab.preservesPitch ? lab.fineTuneCents || 0 : 0;
      if (this.vocalSource) {
        this.vocalSource.playbackRate.setTargetAtTime(targetRate, this.ctx.currentTime, 0.02);
        this.vocalSource.detune.setTargetAtTime(detune, this.ctx.currentTime, 0.02);
      }
      if (this.instrumentalSource) {
        this.instrumentalSource.playbackRate.setTargetAtTime(targetRate, this.ctx.currentTime, 0.02);
        this.instrumentalSource.detune.setTargetAtTime(detune, this.ctx.currentTime, 0.02);
      }
    }
  }

  private async ensureLabQuantizerWorklet(ctx: AudioContext): Promise<void> {
    if (this.labQuantizerReady || this.labQuantizerLoading) return;
    if (!ctx.audioWorklet || !this.labPostShaperGain || !this.labCompressor) return;
    this.labQuantizerLoading = true;
    let blobUrl: string | null = null;
    try {
      const blob = new Blob([LAB_QUANTIZER_WORKLET_CODE], {
        type: 'application/javascript',
      });
      blobUrl = URL.createObjectURL(blob);
      await ctx.audioWorklet.addModule(blobUrl);
      const node = new AudioWorkletNode(ctx, 'lumina-lab-quantizer', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      this.labQuantizerWetGain = this.labQuantizerWetGain || ctx.createGain();
      this.labQuantizerWetGain.gain.value = 0;
      this.labPostShaperGain.connect(node);
      node.connect(this.labQuantizerWetGain);
      this.labQuantizerWetGain.connect(this.labCompressor);
      this.labQuantizerNode = node;
      this.labQuantizerReady = true;
      this.applyMusicLabSettings(this.currentLabSettings);
    } catch (err) {
      console.warn('Music Lab quantizer worklet fallback:', err);
    } finally {
      this.labQuantizerLoading = false;
      if (blobUrl) {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch {
          // ignore
        }
      }
    }
  }

  public applyMusicLabSettings(rawSettings: MusicLabSettings): void {
    const settings = normalizeMusicLabSettings(rawSettings);
    this.currentLabSettings = settings;
    this.applyPlaybackSpeedAndPitchToEl();

    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const tc = 0.025;
    const active = Boolean(settings.enabled);

    this.labBypassGain?.gain.setTargetAtTime(active ? 0 : 1, now, tc);
    this.labWetGain?.gain.setTargetAtTime(active ? 1 : 0, now, tc);

    if (!active) {
      this.labQuantizerBypassGain?.gain.setTargetAtTime(1, now, tc);
      this.labQuantizerWetGain?.gain.setTargetAtTime(0, now, tc);
      return;
    }

    // Filters & Harmonic shaping
    if (this.labHpFilter) {
      this.labHpFilter.frequency.setTargetAtTime(settings.highpassHz, now, tc);
      this.labHpFilter.Q.setTargetAtTime(settings.highpassQ, now, tc);
    }
    if (this.labLpFilter) {
      this.labLpFilter.frequency.setTargetAtTime(settings.lowpassHz, now, tc);
      this.labLpFilter.Q.setTargetAtTime(settings.lowpassQ, now, tc);
    }
    if (this.labSubHarmonicFilter) {
      this.labSubHarmonicFilter.gain.setTargetAtTime(settings.subBassHarmonic * 0.11, now, tc);
    }
    if (this.labMidFocusFilter) {
      this.labMidFocusFilter.frequency.setTargetAtTime(settings.midFocusFreqHz, now, tc);
      this.labMidFocusFilter.gain.setTargetAtTime(settings.midFocusGainDb, now, tc);
    }
    if (this.labAirFilter) {
      this.labAirFilter.gain.setTargetAtTime(settings.airPresenceGainDb, now, tc);
    }

    // Analog Tube Saturation Curve
    if (this.labWaveShaper && Math.abs(settings.tubeDrive - this.lastLabTubeDrive) >= 0.5) {
      this.lastLabTubeDrive = settings.tubeDrive;
      this.labWaveShaper.curve = buildTubeSaturationCurve(settings.tubeDrive);
    }

    // Real-time Sample-Rate Decimation & Bit-Depth Quantizer
    const needsQuantize =
      settings.targetSampleRateHz < Math.min(48000, this.ctx.sampleRate - 200) ||
      settings.bitDepth < 24;
    if (needsQuantize && !this.labQuantizerReady) {
      void this.ensureLabQuantizerWorklet(this.ctx);
    }
    if (this.labQuantizerReady && this.labQuantizerNode) {
      const holdSamples = Math.max(
        1,
        Math.min(64, this.ctx.sampleRate / Math.max(6000, settings.targetSampleRateHz))
      );
      const params = this.labQuantizerNode.parameters as unknown as {
        get(name: string): AudioParam | undefined;
      };
      params.get('holdSamples')?.setTargetAtTime(needsQuantize ? holdSamples : 1, now, tc);
      params.get('bitDepth')?.setTargetAtTime(settings.bitDepth, now, tc);
      params.get('ditherAmount')?.setTargetAtTime(settings.ditherAmount / 100, now, tc);
      this.labQuantizerBypassGain?.gain.setTargetAtTime(needsQuantize ? 0 : 1, now, tc);
      this.labQuantizerWetGain?.gain.setTargetAtTime(needsQuantize ? 1 : 0, now, tc);
    } else {
      this.labQuantizerBypassGain?.gain.setTargetAtTime(1, now, tc);
      this.labQuantizerWetGain?.gain.setTargetAtTime(0, now, tc);
    }

    // Dynamics Compressor
    if (this.labCompressor) {
      this.labCompressor.threshold.setTargetAtTime(settings.compressorThresholdDb, now, tc);
      this.labCompressor.ratio.setTargetAtTime(settings.compressorRatio, now, tc);
      this.labCompressor.attack.setTargetAtTime(settings.compressorAttackMs / 1000, now, tc);
      this.labCompressor.release.setTargetAtTime(settings.compressorReleaseMs / 1000, now, tc);
    }

    // M/S Stereo Width + Mono Fold + Right Phase + Haas Delay
    const sideGain = settings.monoFold ? 0 : settings.labStereoWidth / 100;
    this.labMidGain?.gain.setTargetAtTime(1, now, tc);
    this.labSideGain?.gain.setTargetAtTime(sideGain, now, tc);
    this.labPhaseInvertRightGain?.gain.setTargetAtTime(
      settings.phaseInvertRight ? -1 : 1,
      now,
      tc
    );
    this.labHaasDelayR?.delayTime.setTargetAtTime(settings.haasDelayMs / 1000, now, tc);

    // Feedback Echo
    const echoMixRatio = settings.echoMix / 100;
    this.labEchoDelay?.delayTime.setTargetAtTime(settings.echoDelayMs / 1000, now, tc);
    this.labEchoFeedbackGain?.gain.setTargetAtTime(settings.echoFeedback / 100, now, tc);
    this.labEchoWetGain?.gain.setTargetAtTime(echoMixRatio, now, tc);
    this.labEchoDryGain?.gain.setTargetAtTime(1 - echoMixRatio * 0.25, now, tc);

    // Convolution Hall Reverb
    if (
      this.labConvolver &&
      Math.abs(settings.reverbDecaySec - this.lastLabReverbDecay) >= 0.25
    ) {
      this.lastLabReverbDecay = settings.reverbDecaySec;
      this.labConvolver.buffer = this.createStereoImpulseResponse(
        this.ctx,
        settings.reverbDecaySec,
        2.3
      );
    }
    const revWet = settings.reverbWet / 100;
    this.labReverbWetGain?.gain.setTargetAtTime(revWet, now, tc);
    this.labReverbDryGain?.gain.setTargetAtTime(1 - revWet * 0.35, now, tc);

    // Pan & Output Trim
    this.labPanner?.pan.setTargetAtTime(settings.stereoPan / 100, now, tc);
    const trimLinear = Math.pow(10, settings.outputTrimDb / 20);
    this.labOutputTrimGain?.gain.setTargetAtTime(trimLinear, now, tc);
  }

  /**
   * Computes real-time RMS output levels for both separated Vocal and Instrumental stems.
   */
  public getStemLevels(): StemMeterLevels {
    if (
      !this.ctx ||
      !this.vocalAnalyser ||
      !this.instrumentalAnalyser ||
      !this.currentSettings.stemModeActive ||
      !this.hasLoadedStems ||
      this.audioEl.paused
    ) {
      return { vocalLevel: 0, instrumentalLevel: 0 };
    }

    this.syncStemsIfNeeded();

    const measure = (node: AnalyserNode): number => {
      node.getByteTimeDomainData(this.stemTimeBuffer);
      let sq = 0;
      for (let i = 0; i < this.stemTimeBuffer.length; i++) {
        const s = (this.stemTimeBuffer[i] - 128) / 128;
        sq += s * s;
      }
      const rms = Math.sqrt(sq / this.stemTimeBuffer.length);
      return Math.min(1, rms * 3.2);
    };

    return {
      vocalLevel: measure(this.vocalAnalyser),
      instrumentalLevel: measure(this.instrumentalAnalyser),
    };
  }

  /**
   * Computes real-time spectral bands and waveform directly from AnalyserNode.
   * Contains zero simulated or randomized values.
   */
  public getAnalysisFrame(): AudioAnalysisFrame {
    if (!this.analyser || !this.ctx) {
      return {
        bass: 0,
        mid: 0,
        high: 0,
        volume: 0,
        frequencies: this.freqBuffer,
        waveform: this.timeBuffer,
      };
    }

    this.syncStemsIfNeeded();
    this.analyser.getByteFrequencyData(this.freqBuffer);
    this.analyser.getByteTimeDomainData(this.timeBuffer);

    const binCount = this.freqBuffer.length;
    const nyquist = this.ctx.sampleRate / 2;
    const hzPerBin = nyquist / binCount;

    let bassSum = 0;
    let bassCount = 0;
    let midSum = 0;
    let midCount = 0;
    let highSum = 0;
    let highCount = 0;

    for (let i = 0; i < binCount; i++) {
      const freq = i * hzPerBin;
      const val = this.freqBuffer[i] / 255;
      if (freq >= 20 && freq < 250) {
        bassSum += val;
        bassCount++;
      } else if (freq >= 250 && freq < 2600) {
        midSum += val;
        midCount++;
      } else if (freq >= 2600 && freq <= 16000) {
        highSum += val;
        highCount++;
      }
    }

    let sqSum = 0;
    for (let i = 0; i < this.timeBuffer.length; i++) {
      const centered = (this.timeBuffer[i] - 128) / 128;
      sqSum += centered * centered;
    }
    const rms = Math.sqrt(sqSum / this.timeBuffer.length);
    const volume = Math.min(1, rms * 2.4);

    return {
      bass: bassCount > 0 ? bassSum / bassCount : 0,
      mid: midCount > 0 ? midSum / midCount : 0,
      high: highCount > 0 ? highSum / highCount : 0,
      volume,
      frequencies: this.freqBuffer,
      waveform: this.timeBuffer,
    };
  }
}

export const audioEngine = new LuminaAudioEngine();
