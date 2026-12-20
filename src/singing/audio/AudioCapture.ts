import { createSingingWorkletBlobUrl } from './AudioWorkletProcessor';
import { detectPitchYin, PitchDetectionResult, hzToMidi, midiToNoteName } from './PitchDetector';

export type MicCaptureStatus =
  | 'idle'
  | 'requesting'
  | 'ready'
  | 'denied'
  | 'no-device'
  | 'busy'
  | 'insecure-context'
  | 'error';

export type MicProcessingMode = 'worklet' | 'analyser-fallback';

export interface MicCaptureOptions {
  /** Prefer raw voice capture for headphone mode (disables browser AGC/NS/AEC). */
  rawHeadphoneMode?: boolean;
  onInterrupt?: (reason: string) => void;
}

export interface MicFrameResult {
  pitch: PitchDetectionResult;
  mode: MicProcessingMode;
}

/**
 * Manages real-time microphone acquisition with AudioWorklet-first DSP
 * and graceful fallback to AnalyserNode + main-thread YIN when AudioWorklet is unavailable.
 */
export class AudioCapture {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private highpass: BiquadFilterNode | null = null;
  private lowpass: BiquadFilterNode | null = null;
  private analyser: AnalyserNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private workletBlobUrl: string | null = null;
  private fallbackBuf: Float32Array<ArrayBuffer> | null = null;

  private mode: MicProcessingMode = 'analyser-fallback';
  private latestWorkletResult: PitchDetectionResult = {
    freqHz: 0,
    midi: 0,
    noteName: '—',
    rms: 0,
    clarity: 0,
    hasEnergy: false,
  };
  private deviceChangeHandler: (() => void) | null = null;
  private onInterruptCb?: (reason: string) => void;

  public get processingMode(): MicProcessingMode {
    return this.mode;
  }

  public get sampleRate(): number {
    return this.ctx?.sampleRate || 44100;
  }

  public get analyserNode(): AnalyserNode | null {
    return this.analyser;
  }

  public get isActive(): boolean {
    return Boolean(this.stream && this.ctx && this.ctx.state !== 'closed');
  }

  public async start(options?: MicCaptureOptions): Promise<{
    ok: boolean;
    status: MicCaptureStatus;
    message?: string;
    mode?: MicProcessingMode;
  }> {
    this.stop();
    this.onInterruptCb = options?.onInterrupt;

    if (!window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
      return {
        ok: false,
        status: 'insecure-context',
        message: '当前页面非 HTTPS 安全环境，浏览器限制访问麦克风。',
      };
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      return {
        ok: false,
        status: 'no-device',
        message: '当前浏览器不支持麦克风采集接口。',
      };
    }

    const preferRaw = options?.rawHeadphoneMode === true;

    let stream: MediaStream;
    try {
      // Headphone mode requests raw signal; speaker mode enables AEC/NS to suppress playback bleed.
      const constraints: MediaStreamConstraints = {
        audio: {
          echoCancellation: !preferRaw,
          noiseSuppression: !preferRaw,
          autoGainControl: !preferRaw,
          channelCount: 1,
        },
        video: false,
      };
      stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      const name = (err as DOMException)?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        return {
          ok: false,
          status: 'denied',
          message: '未能获取麦克风权限。请在浏览器地址栏左侧允许麦克风访问后重试。',
        };
      }
      if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        return {
          ok: false,
          status: 'no-device',
          message: '未检测到可用麦克风设备，请连接耳机或麦克风后重试。',
        };
      }
      if (name === 'NotReadableError' || name === 'TrackStartError') {
        return {
          ok: false,
          status: 'busy',
          message: '麦克风正被其他应用占用，请关闭占用程序后重试。',
        };
      }
      return {
        ok: false,
        status: 'error',
        message: '启动麦克风失败，请检查系统音频设置后重试。',
      };
    }

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }

      const source = ctx.createMediaStreamSource(stream);
      // Band-pass pre-filter strips DC offset, mains hum & hiss while preserving 85..1300 Hz vocals
      const highpass = ctx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 85;
      highpass.Q.value = 0.707;

      const lowpass = ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = 1300;
      lowpass.Q.value = 0.707;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;

      source.connect(highpass);
      highpass.connect(lowpass);
      lowpass.connect(analyser);

      // Prefer off-main-thread AudioWorklet for low-latency mobile & desktop performance
      let usedWorklet = false;
      if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
        try {
          const blobUrl = createSingingWorkletBlobUrl();
          await ctx.audioWorklet.addModule(blobUrl);
          const workletNode = new AudioWorkletNode(ctx, 'singing-yin-processor', {
            numberOfInputs: 1,
            numberOfOutputs: 0,
            channelCount: 1,
          });
          workletNode.port.onmessage = (event) => {
            const d = event.data as {
              freqHz?: number;
              rms?: number;
              clarity?: number;
              hasEnergy?: boolean;
            };
            const freqHz = d?.freqHz || 0;
            const midi = freqHz > 0 ? hzToMidi(freqHz) : 0;
            this.latestWorkletResult = {
              freqHz,
              midi,
              noteName: midiToNoteName(midi),
              rms: d?.rms || 0,
              clarity: d?.clarity || 0,
              hasEnergy: Boolean(d?.hasEnergy),
            };
          };
          lowpass.connect(workletNode);
          this.workletNode = workletNode;
          this.workletBlobUrl = blobUrl;
          usedWorklet = true;
        } catch {
          // Graceful fallback to AnalyserNode + main-thread YIN
          usedWorklet = false;
        }
      }

      this.stream = stream;
      this.ctx = ctx;
      this.sourceNode = source;
      this.highpass = highpass;
      this.lowpass = lowpass;
      this.analyser = analyser;
      this.fallbackBuf = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      this.mode = usedWorklet ? 'worklet' : 'analyser-fallback';

      // Watch for audio track interruption (e.g., headphone unplugged, OS mute)
      stream.getAudioTracks().forEach((tr) => {
        tr.onended = () => {
          this.onInterruptCb?.('麦克风输入已中断（可能是耳机或外设断开）。');
        };
      });

      this.deviceChangeHandler = () => {
        const live = this.stream?.getAudioTracks().some((tr) => tr.readyState === 'live');
        if (!live && this.stream) {
          this.onInterruptCb?.('检测到音频设备变更，麦克风已断开。');
        }
      };
      navigator.mediaDevices?.addEventListener?.('devicechange', this.deviceChangeHandler);

      return { ok: true, status: 'ready', mode: this.mode };
    } catch {
      stream.getTracks().forEach((tr) => tr.stop());
      return {
        ok: false,
        status: 'error',
        message: '无法初始化音频处理引擎。',
      };
    }
  }

  private lastPostedRms = -1;
  private lastPostedYin = -1;

  public updateThresholds(rmsThreshold: number, yinThreshold = 0.22): void {
    if (
      this.workletNode &&
      (Math.abs(rmsThreshold - this.lastPostedRms) > 0.001 ||
        Math.abs(yinThreshold - this.lastPostedYin) > 0.005)
    ) {
      this.lastPostedRms = rmsThreshold;
      this.lastPostedYin = yinThreshold;
      this.workletNode.port.postMessage({ rmsThreshold, yinThreshold });
    }
  }

  public async ensureResumed(): Promise<void> {
    if (this.ctx && this.ctx.state === 'suspended') {
      await this.ctx.resume().catch(() => {});
    }
  }

  public samplePitch(rmsThreshold: number, yinThreshold = 0.22): MicFrameResult {
    if (this.mode === 'worklet' && this.workletNode) {
      this.updateThresholds(rmsThreshold, yinThreshold);
      return {
        pitch: this.latestWorkletResult,
        mode: 'worklet',
      };
    }

    if (this.analyser && this.fallbackBuf && this.ctx) {
      this.analyser.getFloatTimeDomainData(this.fallbackBuf);
      return {
        pitch: detectPitchYin(this.fallbackBuf, this.ctx.sampleRate, {
          rmsThreshold,
          yinThreshold,
        }),
        mode: 'analyser-fallback',
      };
    }

    return {
      pitch: { freqHz: 0, midi: 0, noteName: '—', rms: 0, clarity: 0, hasEnergy: false },
      mode: this.mode,
    };
  }

  public stop(): void {
    if (this.deviceChangeHandler) {
      navigator.mediaDevices?.removeEventListener?.('devicechange', this.deviceChangeHandler);
      this.deviceChangeHandler = null;
    }
    try {
      this.workletNode?.disconnect();
    } catch {
      // ignore
    }
    this.workletNode = null;

    if (this.workletBlobUrl) {
      URL.revokeObjectURL(this.workletBlobUrl);
      this.workletBlobUrl = null;
    }

    try {
      this.sourceNode?.disconnect();
      this.highpass?.disconnect();
      this.lowpass?.disconnect();
      this.analyser?.disconnect();
    } catch {
      // ignore
    }
    this.sourceNode = null;
    this.highpass = null;
    this.lowpass = null;
    this.analyser = null;
    this.fallbackBuf = null;

    if (this.stream) {
      this.stream.getTracks().forEach((tr) => tr.stop());
      this.stream = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }

    this.latestWorkletResult = {
      freqHz: 0,
      midi: 0,
      noteName: '—',
      rms: 0,
      clarity: 0,
      hasEnergy: false,
    };
  }
}
